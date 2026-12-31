/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

package platformsdk

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"runtime/debug"
	"strings"
	"sync"
	"time"
)

// RouteHandler serves 1 route callback. ctx ends at the scope deadline or when Kibana closes the
// connection. Returning an error gives the end user Kibana's usual 500.
type RouteHandler func(ctx context.Context, req *Request, scope *Scope) (*Response, error)

// SetupContext is passed to Setup at the first init.
type SetupContext struct {
	Config   json.RawMessage
	Modules  map[string]string // negotiated version per need
	HostInfo HostInfo
	Log      *Logger
}

// Plugin is a plugin implementation: its manifest plus callbacks keyed by manifest ids.
type Plugin struct {
	Manifest *Manifest
	// Setup runs once per process, at the first init. Init carries no host URL, so it cannot call
	// the host.
	Setup func(SetupContext) error
	// Routes maps route ids from the manifest to handlers.
	Routes map[string]RouteHandler
	// Start, Stop and Events run in background scopes. All optional. Start runs after every init and
	// must be idempotent.
	Start  func(ctx context.Context, scope *Scope) error
	Stop   func(ctx context.Context, scope *Scope) error
	Events func(ctx context.Context, scope *Scope, events []Event) error
}

// Server serves spec/plugin.openapi.yaml for 1 plugin.
type Server struct {
	plugin    *Plugin
	secretSum [32]byte
	secret    string
	logs      *logSink
	log       *Logger
	maxBody   int64
	now       func() time.Time

	mu          sync.Mutex
	initialized bool
	config      []byte // canonical JSON of the config of the first init
	modules     map[string]string
	hostInfo    HostInfo
}

// NewServer checks the plugin against its manifest and returns the HTTP server for it.
func NewServer(plugin *Plugin, secret string, stdout io.Writer, shipLogsToHost bool) (*Server, error) {
	if plugin.Manifest == nil {
		return nil, errors.New("plugin has no manifest")
	}
	if len(secret) < 32 {
		return nil, errors.New("KBN_SDK_SECRET must be at least 32 characters")
	}
	for id := range plugin.Routes {
		if _, ok := plugin.Manifest.Route(id); !ok {
			return nil, fmt.Errorf("handler for route %q, which the manifest does not declare", id)
		}
	}
	for _, r := range plugin.Manifest.Contributes.Routes {
		if _, ok := plugin.Routes[r.ID]; !ok {
			return nil, fmt.Errorf("manifest route %q has no handler", r.ID)
		}
	}
	sink := newLogSink(stdout, shipLogsToHost)
	return &Server{
		plugin:    plugin,
		secret:    secret,
		secretSum: sha256.Sum256([]byte(secret)),
		logs:      sink,
		log:       &Logger{sink: sink},
		maxBody:   plugin.Manifest.MaxBodyBytes(),
		now:       time.Now,
	}, nil
}

// Logger returns the plugin's root logger.
func (s *Server) Logger() *Logger { return s.log }

// Initialized reports whether an init has completed.
func (s *Server) Initialized() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.initialized
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/v1/health" && r.Method == http.MethodGet {
		s.health(w)
		return
	}
	// Authenticate from the headers before reading any of the body.
	if !s.authorized(r.Header.Get("authorization")) {
		// Close the connection: otherwise net/http drains up to 256 KiB of the unread body before it
		// writes the response.
		w.Header().Set("connection", "close")
		writeError(w, &Error{Code: CodeUnauthorized, Message: "unauthorized", StatusCode: 401})
		return
	}
	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/v1/manifest":
		w.Header().Set("content-type", "application/json; charset=utf-8")
		_, _ = w.Write(s.plugin.Manifest.Raw)
	case r.Method == http.MethodPost && r.URL.Path == "/v1/init":
		s.init(w, r)
	case r.Method == http.MethodPost && r.URL.Path == "/v1/start":
		s.lifecycle(w, r, "start", s.plugin.Start)
	case r.Method == http.MethodPost && r.URL.Path == "/v1/stop":
		s.lifecycle(w, r, "stop", s.plugin.Stop)
	case r.Method == http.MethodPost && r.URL.Path == "/v1/events":
		s.events(w, r)
	case r.Method == http.MethodPost && r.URL.Path == "/v1/http.routes@1/invoke":
		s.invoke(w, r)
	default:
		writeError(w, NewError(CodeNotFound, "no operation %s %s", r.Method, r.URL.Path))
	}
}

func (s *Server) authorized(header string) bool {
	scheme, value, ok := strings.Cut(header, " ")
	if !ok || !strings.EqualFold(scheme, "bearer") {
		// Still compare, so a missing or malformed header costs the same. The secret has at least
		// 32 characters, so the empty value never matches.
		value = ""
	}
	sum := sha256.Sum256([]byte(strings.TrimSpace(value)))
	return subtle.ConstantTimeCompare(sum[:], s.secretSum[:]) == 1
}

func (s *Server) health(w http.ResponseWriter) {
	m := s.plugin.Manifest
	writeJSON(w, 200, Health{Status: "ok", PluginID: m.ID, Version: m.Version, Protocol: m.Protocol, Initialized: s.Initialized()})
}

// readBody decodes a JSON body within the size limit.
func (s *Server) readBody(w http.ResponseWriter, r *http.Request, out any) *Error {
	if r.ContentLength > s.maxBody {
		return &Error{Code: CodeBadRequest, Message: "request body is too large", StatusCode: 413}
	}
	payload, err := io.ReadAll(http.MaxBytesReader(w, r.Body, s.maxBody))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return &Error{Code: CodeBadRequest, Message: "request body is too large", StatusCode: 413}
		}
		return NewError(CodeAborted, "could not read the request body: %v", err)
	}
	if err := json.Unmarshal(payload, out); err != nil {
		return NewError(CodeBadRequest, "invalid JSON body: %v", err)
	}
	return nil
}

func canonicalJSON(raw json.RawMessage) ([]byte, error) {
	if len(raw) == 0 {
		return []byte("null"), nil
	}
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		return nil, err
	}
	return json.Marshal(v) // map keys are sorted, so equal values give equal bytes
}

func (s *Server) init(w http.ResponseWriter, r *http.Request) {
	var req InitRequest
	if err := s.readBody(w, r, &req); err != nil {
		writeError(w, err)
		return
	}
	m := s.plugin.Manifest
	if req.PluginID != m.ID {
		writeError(w, NewError(CodeIncompatible, "init for plugin %q, this process is %q", req.PluginID, m.ID))
		return
	}
	if req.Protocol != m.Protocol {
		writeError(w, NewError(CodeIncompatible, "init for protocol %d, this process speaks %d", req.Protocol, m.Protocol))
		return
	}
	if reasons := CheckInitModules(m.Needs, req.Modules); len(reasons) > 0 {
		e := NewError(CodeIncompatible, "%s", strings.Join(reasons, "; "))
		e.Details = map[string]any{"reasons": reasons}
		s.log.Error("refusing init: " + e.Message)
		writeError(w, e)
		return
	}
	config, err := canonicalJSON(req.Config)
	if err != nil {
		writeError(w, NewError(CodeBadRequest, "invalid config: %v", err))
		return
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.initialized {
		if !bytes.Equal(config, s.config) {
			writeError(w, NewError(CodeIncompatible, "init with a different config; restart the process to change config"))
			return
		}
	} else {
		if s.plugin.Setup != nil {
			if err := safeCall(func() error {
				return s.plugin.Setup(SetupContext{Config: req.Config, Modules: req.Modules, HostInfo: req.Host.Info, Log: s.log})
			}); err != nil {
				writeError(w, s.internalError("setup failed", err))
				return
			}
		}
		s.initialized = true
		s.config = config
		s.log.Info(fmt.Sprintf("initialized by Kibana %s (%s)", req.Host.Info.KibanaVersion, req.Host.Info.InstanceID))
	}
	// Applied on every init: a Kibana restart may change them.
	s.modules = req.Modules
	s.hostInfo = req.Host.Info
	s.logs.setLevel(req.LogLevel)
	writeJSON(w, 200, Ok{Ok: true})
}

func (s *Server) dev() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.hostInfo.Dev
}

func (s *Server) internalError(message string, err error) *Error {
	e := NewError(CodeInternalError, "%s: %v", message, err)
	var p *panicError
	if errors.As(err, &p) && s.dev() {
		e.Stack = p.stack
	}
	s.log.Error(e.Message)
	return e
}

// openScope validates the envelope and builds the scope for 1 callback.
func (s *Server) openScope(env *CallbackEnvelope, wantKind string) (*Scope, *Error) {
	if !s.Initialized() {
		// Kibana connects again (health, manifest, init) when a call answers unavailable.
		return nil, NewError(CodeUnavailable, "plugin is not initialized")
	}
	if env.Host.URL == "" || env.Scope.Token == "" || env.Scope.ID == "" || env.Scope.Deadline == 0 {
		return nil, NewError(CodeBadRequest, "callback envelope is missing host or scope fields")
	}
	if env.Scope.Kind != wantKind {
		return nil, NewError(CodeBadRequest, "expected a %s scope, got %q", wantKind, env.Scope.Kind)
	}
	return &Scope{
		ID:        env.Scope.ID,
		Kind:      env.Scope.Kind,
		Deadline:  time.UnixMilli(env.Scope.Deadline),
		Principal: env.Scope.Principal,
		Space:     env.Scope.Space,
		RequestID: env.Scope.RequestID,
		Locale:    env.Scope.Locale,
		License:   env.Scope.License,
		Log:       &Logger{sink: s.logs, scopeID: env.Scope.ID},
		hostURL:   env.Host.URL,
		token:     env.Scope.Token,
		secret:    s.secret,
		needs:     s.plugin.Manifest.Needs,
	}, nil
}

// runInScope runs fn under the scope's deadline and the connection's context, then ships queued
// logs while the token is still valid and closes the scope. It answers timeout when the callback
// ends after the deadline, even if fn finished.
func runInScope[T any](s *Server, r *http.Request, scope *Scope, fn func(ctx context.Context) (T, error)) (T, *Error) {
	var zero T
	ctx, cancel := context.WithDeadline(r.Context(), scope.Deadline)
	defer cancel()
	defer scope.close()

	if !s.now().Before(scope.Deadline) {
		return zero, NewError(CodeTimeout, "scope deadline passed before the callback started")
	}
	type result struct {
		value T
		err   error
	}
	done := make(chan result, 1)
	go func() {
		var value T
		err := safeCall(func() error {
			var err error
			value, err = fn(ctx)
			return err
		})
		done <- result{value, err}
	}()

	var res result
	select {
	case res = <-done:
	case <-ctx.Done():
		// The handler keeps running until it notices; its scope is closed so host calls fail.
		scope.close()
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return zero, NewError(CodeTimeout, "callback did not finish before its deadline")
		}
		return zero, NewError(CodeAborted, "Kibana closed the connection")
	}

	var outErr *Error
	if res.err != nil {
		var sdkErr *Error
		if errors.As(res.err, &sdkErr) && (sdkErr.Code == CodeTimeout || sdkErr.Code == CodeAborted) && ctx.Err() != nil {
			outErr = sdkErr
		} else {
			outErr = s.internalError("handler failed", res.err) // logged now, so it ships with this scope
		}
	}

	flushCtx, flushCancel := context.WithDeadline(r.Context(), scope.Deadline)
	s.logs.flush(flushCtx, scope)
	flushCancel()

	if !s.now().Before(scope.Deadline) {
		return zero, NewError(CodeTimeout, "callback finished after its deadline")
	}
	if outErr != nil {
		return zero, outErr
	}
	return res.value, nil
}

func (s *Server) lifecycle(w http.ResponseWriter, r *http.Request, name string, fn func(context.Context, *Scope) error) {
	var env CallbackEnvelope
	if err := s.readBody(w, r, &env); err != nil {
		writeError(w, err)
		return
	}
	scope, sdkErr := s.openScope(&env, "background")
	if sdkErr != nil {
		writeError(w, sdkErr)
		return
	}
	scope.Log.Info(name + " callback from Kibana")
	_, sdkErr = runInScope(s, r, scope, func(ctx context.Context) (struct{}, error) {
		if fn == nil {
			return struct{}{}, nil
		}
		return struct{}{}, fn(ctx, scope)
	})
	if sdkErr != nil {
		writeError(w, sdkErr)
		return
	}
	writeJSON(w, 200, Ok{Ok: true})
}

func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	var req EventsRequest
	if err := s.readBody(w, r, &req); err != nil {
		writeError(w, err)
		return
	}
	for _, e := range req.Events {
		if !s.plugin.Manifest.subscribes(e.Type) {
			writeError(w, NewError(CodeBadRequest, "plugin did not subscribe to event %q", e.Type))
			return
		}
	}
	scope, sdkErr := s.openScope(&req.CallbackEnvelope, "background")
	if sdkErr != nil {
		writeError(w, sdkErr)
		return
	}
	_, sdkErr = runInScope(s, r, scope, func(ctx context.Context) (struct{}, error) {
		if s.plugin.Events == nil {
			return struct{}{}, nil
		}
		return struct{}{}, s.plugin.Events(ctx, scope, req.Events)
	})
	if sdkErr != nil {
		writeError(w, sdkErr)
		return
	}
	writeJSON(w, 200, Ok{Ok: true})
}

func (s *Server) invoke(w http.ResponseWriter, r *http.Request) {
	var req InvokeRequest
	if err := s.readBody(w, r, &req); err != nil {
		writeError(w, err)
		return
	}
	scope, sdkErr := s.openScope(&req.CallbackEnvelope, "request")
	if sdkErr != nil {
		writeError(w, sdkErr)
		return
	}
	handler, ok := s.plugin.Routes[req.RouteID]
	if !ok {
		writeError(w, NewError(CodeNotFound, "no route %q", req.RouteID))
		return
	}
	res, sdkErr := runInScope(s, r, scope, func(ctx context.Context) (*Response, error) {
		return handler(ctx, &req.Request, scope)
	})
	if sdkErr != nil {
		writeError(w, sdkErr)
		return
	}
	if res == nil || res.StatusCode < 200 || res.StatusCode > 599 {
		writeError(w, s.internalError("handler returned an invalid response", fmt.Errorf("%+v", res)))
		return
	}
	writeJSON(w, 200, invokeResponse{Response: res})
}

type panicError struct {
	value any
	stack string
}

func (p *panicError) Error() string { return fmt.Sprintf("panic: %v", p.value) }

func safeCall(fn func() error) (err error) {
	defer func() {
		if v := recover(); v != nil {
			err = &panicError{value: v, stack: string(debug.Stack())}
		}
	}()
	return fn()
}

// jsonEqual reports whether 2 JSON documents are equal as values.
func jsonEqual(a, b []byte) bool {
	var va, vb any
	if json.Unmarshal(a, &va) != nil || json.Unmarshal(b, &vb) != nil {
		return false
	}
	return reflect.DeepEqual(va, vb)
}
