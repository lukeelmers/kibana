/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

package platformsdk

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	jsontext "encoding/json/jsontext"
	jsonv2 "encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net/http"
	"runtime/debug"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// RouteHandler serves 1 route callback. ctx ends at the scope deadline or when Kibana closes the
// connection. Returning an error gives the end user Kibana's usual 500.
type RouteHandler func(ctx context.Context, req *Request, scope *Scope) (*Response, error)

// TaskRunner runs 1 attempt of a task type declared in contributes.tasks, in a background scope
// with scope.Task set. Runs are at least once: make them idempotent. A nil result keeps the state.
type TaskRunner func(ctx context.Context, run *TaskRun, scope *Scope) (*TaskResult, error)

// ContractHandler serves 1 contract method declared in contributes.contractMethods.
type ContractHandler func(ctx context.Context, args []json.RawMessage, scope *Scope) (any, error)

// ContractError is an error with an HTTP status for the shell's consumers (like a Boom error). The
// shell rethrows it with Status and Message. Code is an optional string code (details.code);
// Object names the saved object a saved objects error is about (details.object), so the shell can
// rebuild core's decorated error. A handler that returns a *SavedObjectsError gets this mapping
// without building a ContractError.
type ContractError struct {
	Status  int
	Message string
	Code    string
	Object  *ContractErrorObject
}

// ContractErrorObject is details.object of a contract method error.
type ContractErrorObject struct {
	Type string `json:"type"`
	ID   string `json:"id,omitempty"`
}

func (e *ContractError) Error() string { return e.Message }

// SetupContext is passed to Setup at the first init.
type SetupContext struct {
	Config   json.RawMessage
	Modules  map[string]string // negotiated version per need, as the first Kibana served them
	HostInfo HostInfo
	Log      *Logger
}

// Plugin is a plugin implementation: its manifest plus callbacks keyed by manifest ids.
type Plugin struct {
	Manifest *Manifest
	// Setup runs once per process, at the first init. Init carries no host URL, so it cannot call
	// the host. Health keeps answering while it runs.
	Setup func(SetupContext) error
	// Routes maps route ids from the manifest to handlers.
	Routes map[string]RouteHandler
	// Tasks maps task types from the manifest to runners.
	Tasks map[string]TaskRunner
	// ContractMethods maps contract method names from the manifest to handlers.
	ContractMethods map[string]ContractHandler
	// Start, Stop and Events run in background scopes. All optional. Start runs after every init
	// (from every Kibana) and must be idempotent.
	Start  func(ctx context.Context, scope *Scope) error
	Stop   func(ctx context.Context, scope *Scope) error
	Events func(ctx context.Context, scope *Scope, events []Event) error
}

// instanceState is what 1 Kibana negotiated at its init.
type instanceState struct {
	hostInfo HostInfo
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
	// bodyTimeout bounds reading a callback body (60 s, like the host API listener).
	bodyTimeout time.Duration

	initialized atomic.Bool // read by health without any lock
	setupMu     sync.Mutex  // serializes inits (and so setup)
	mu          sync.Mutex  // guards config and instances, never held while plugin code runs
	config      []byte      // canonical JSON of the config of the first init
	instances   map[string]*instanceState

	openScopes sync.Map // scope id -> struct{}
}

// Options configure a Server beyond the process contract defaults.
type Options struct {
	Stdout io.Writer // readiness line and stdout log transport
	Stderr io.Writer // operator copy of records shipped to the host; may be nil
	// LogTransport is KBN_SDK_LOG_TRANSPORT: "stdout", "host", or "" to follow init's
	// stdoutCaptured.
	LogTransport string
}

// NewServer checks the plugin against its manifest and returns the HTTP server for it.
func NewServer(plugin *Plugin, secret string, opts Options) (*Server, error) {
	if plugin.Manifest == nil {
		return nil, errors.New("plugin has no manifest")
	}
	if len(secret) < 32 {
		return nil, errors.New("KBN_SDK_SECRET must be at least 32 characters")
	}
	m := plugin.Manifest
	for id := range plugin.Routes {
		if _, ok := m.Route(id); !ok {
			return nil, fmt.Errorf("handler for route %q, which the manifest does not declare", id)
		}
	}
	for _, r := range m.Contributes.Routes {
		if _, ok := plugin.Routes[r.ID]; !ok {
			return nil, fmt.Errorf("manifest route %q has no handler", r.ID)
		}
	}
	for t := range plugin.Tasks {
		if !m.HasTaskType(t) {
			return nil, fmt.Errorf("runner for task type %q, which the manifest does not declare", t)
		}
	}
	for _, t := range m.Contributes.Tasks {
		if _, ok := plugin.Tasks[t.Type]; !ok {
			return nil, fmt.Errorf("manifest task type %q has no runner", t.Type)
		}
	}
	for name := range plugin.ContractMethods {
		if _, ok := m.ContractMethodScope(name); !ok {
			return nil, fmt.Errorf("handler for contract method %q, which the manifest does not declare", name)
		}
	}
	for _, c := range m.Contributes.ContractMethods {
		if _, ok := plugin.ContractMethods[c.Name]; !ok {
			return nil, fmt.Errorf("manifest contract method %q has no handler", c.Name)
		}
	}
	if opts.Stdout == nil {
		opts.Stdout = io.Discard
	}
	sink := newLogSink(opts.Stdout, opts.Stderr, opts.LogTransport)
	return &Server{
		plugin:      plugin,
		secret:      secret,
		secretSum:   sha256.Sum256([]byte(secret)),
		logs:        sink,
		log:         &Logger{sink: sink},
		maxBody:     m.MaxBodyBytes(),
		now:         time.Now,
		bodyTimeout: 60 * time.Second,
		instances:   map[string]*instanceState{},
	}, nil
}

// Logger returns the plugin's root logger (records outside a scope).
func (s *Server) Logger() *Logger { return s.log }

// Initialized reports whether an init has completed.
func (s *Server) Initialized() bool { return s.initialized.Load() }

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
	case r.Method == http.MethodPost && r.URL.Path == "/v1/tasks@1/run":
		s.runTask(w, r)
	case r.Method == http.MethodPost && r.URL.Path == "/v1/contract@1/invoke":
		s.invokeContract(w, r)
	default:
		writeError(w, NewError(CodeNotFound, "no operation %s %s", r.Method, r.URL.Path))
	}
}

// authorized checks `Bearer <secret>`: scheme case-insensitive, exactly 1 space, value as is,
// compared in constant time.
func (s *Server) authorized(header string) bool {
	scheme, value, ok := strings.Cut(header, " ")
	if !ok || !strings.EqualFold(scheme, "bearer") {
		// Still compare, so a missing or malformed header costs the same. The secret has at least
		// 32 characters, so the empty value never matches.
		value = ""
	}
	sum := sha256.Sum256([]byte(value))
	return subtle.ConstantTimeCompare(sum[:], s.secretSum[:]) == 1
}

func (s *Server) health(w http.ResponseWriter) {
	m := s.plugin.Manifest
	writeJSON(w, 200, Health{Status: "ok", PluginID: m.ID, Version: m.Version, Protocol: m.Protocol, Initialized: s.Initialized()})
}

// readBody decodes a JSON body within the size limit. Names match case-sensitively and duplicate
// names are refused (I-JSON). Lone surrogates are let through as U+FFFD, like encoding/json:
// Kibana forwards end-user strings that contain them.
func (s *Server) readBody(w http.ResponseWriter, r *http.Request, out any) *Error {
	if r.ContentLength > s.maxBody {
		return &Error{Code: CodeBadRequest, Message: "request body is too large", StatusCode: 413}
	}
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(s.now().Add(s.bodyTimeout))
	payload, err := io.ReadAll(http.MaxBytesReader(w, r.Body, s.maxBody))
	_ = rc.SetReadDeadline(time.Time{}) // the callback itself may run until its scope deadline
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return &Error{Code: CodeBadRequest, Message: "request body is too large", StatusCode: 413}
		}
		return NewError(CodeAborted, "could not read the request body: %v", err)
	}
	if err := jsonv2.Unmarshal(payload, out, jsontext.AllowInvalidUTF8(true)); err != nil {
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

	// Only inits wait here; health, manifest and callbacks never take setupMu.
	s.setupMu.Lock()
	defer s.setupMu.Unlock()
	if s.initialized.Load() {
		s.mu.Lock()
		same := bytes.Equal(config, s.config)
		s.mu.Unlock()
		if !same {
			writeError(w, NewError(CodeIncompatible, "init with a different config; restart the process to change config"))
			return
		}
	} else {
		if s.plugin.Setup != nil {
			if err := safeCall(func() error {
				// Setup's logger keeps its out-of-scope records for this Kibana's scopes.
				setupLog := *s.log
				setupLog.instanceID = req.Host.Info.InstanceID
				return s.plugin.Setup(SetupContext{Config: req.Config, Modules: req.Modules, HostInfo: req.Host.Info, Log: &setupLog})
			}); err != nil {
				writeError(w, s.internalError(req.Host.Info.InstanceID, "setup failed", err))
				return
			}
		}
		s.mu.Lock()
		s.config = config
		s.mu.Unlock()
		s.initialized.Store(true)
	}
	// Kept per Kibana: a restart of 1 Kibana, or another Kibana, must not change the others.
	s.mu.Lock()
	s.instances[req.Host.Info.InstanceID] = &instanceState{hostInfo: req.Host.Info}
	s.mu.Unlock()
	stdoutCaptured := req.StdoutCaptured == nil || *req.StdoutCaptured
	s.logs.applyInit(req.Host.Info.InstanceID, req.LogLevel, stdoutCaptured)
	s.log.Info(fmt.Sprintf("initialized by Kibana %s (%s)", req.Host.Info.KibanaVersion, req.Host.Info.InstanceID))
	writeJSON(w, 200, Ok{Ok: true})
}

// dev reports whether the Kibana with this instance id runs in development mode.
func (s *Server) dev(instanceID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if st := s.instances[instanceID]; st != nil {
		return st.hostInfo.Dev
	}
	return false
}

func (s *Server) internalError(instanceID, message string, err error) *Error {
	e := NewError(CodeInternalError, "%s: %v", message, err)
	var p *panicError
	if errors.As(err, &p) && s.dev(instanceID) {
		e.Stack = p.stack
	}
	return e
}

// openScope validates the envelope and builds the scope for 1 callback. The caller must defer
// release.
func (s *Server) openScope(r *http.Request, env *CallbackEnvelope, wantKind string) (*Scope, *Error) {
	if !s.Initialized() {
		// Kibana connects again (health, manifest, init) when a call answers unavailable.
		return nil, NewError(CodeUnavailable, "plugin is not initialized")
	}
	if env.Host.URL == "" || env.Scope.Token == "" || env.Scope.ID == "" || env.Scope.Deadline == 0 {
		return nil, NewError(CodeBadRequest, "callback envelope is missing host or scope fields")
	}
	if wantKind != "" && env.Scope.Kind != wantKind {
		return nil, NewError(CodeBadRequest, "expected a %s scope, got %q", wantKind, env.Scope.Kind)
	}
	if _, loaded := s.openScopes.LoadOrStore(env.Scope.ID, struct{}{}); loaded {
		return nil, NewError(CodeBadRequest, "scope %s is already open", env.Scope.ID)
	}
	ctx, cancel := context.WithDeadline(r.Context(), time.UnixMilli(env.Scope.Deadline))
	logs := &scopeLogs{}
	return &Scope{
		ID:         env.Scope.ID,
		Kind:       env.Scope.Kind,
		Deadline:   time.UnixMilli(env.Scope.Deadline),
		Principal:  env.Scope.Principal,
		Space:      env.Scope.Space,
		RequestID:  env.Scope.RequestID,
		Locale:     env.Scope.Locale,
		License:    env.Scope.License,
		Task:       env.Scope.Task,
		InstanceID: env.Host.InstanceID,
		Log:        &Logger{sink: s.logs, scopeID: env.Scope.ID, scope: logs},
		hostURL:    env.Host.URL,
		token:      env.Scope.Token,
		secret:     s.secret,
		manifest:   s.plugin.Manifest,
		esMode:     env.Scope.Elasticsearch.Mode,
		logs:       logs,
		now:        s.now,
		ctx:        ctx,
		cancel:     cancel,
	}, nil
}

// runInScope runs fn under the scope's context (deadline and Kibana's connection). When fn ends in
// time it ships the scope's logs while the token is still valid. It answers timeout when the
// deadline passed, even if fn finished, and closes the scope in every case.
func runInScope[T any](s *Server, scope *Scope, fn func(ctx context.Context) (T, error)) (T, *Error) {
	var zero T
	defer s.openScopes.Delete(scope.ID)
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
			value, err = fn(scope.ctx)
			return err
		})
		done <- result{value, err}
	}()

	var res result
	select {
	case res = <-done:
	case <-scope.ctx.Done():
		// The handler keeps running until it notices; the scope is closed, so its host calls fail.
		s.requeue(scope)
		if errors.Is(scope.ctx.Err(), context.DeadlineExceeded) {
			return zero, NewError(CodeTimeout, "callback did not finish before its deadline")
		}
		return zero, NewError(CodeAborted, "Kibana closed the connection")
	}

	var outErr *Error
	if res.err != nil {
		var sdkErr *Error
		if errors.As(res.err, &sdkErr) && (sdkErr.Code == CodeTimeout || sdkErr.Code == CodeAborted) && scope.ctx.Err() != nil {
			outErr = sdkErr
		} else {
			outErr = s.internalError(scope.InstanceID, "handler failed", res.err)
			scope.Log.Error(outErr.Message) // ships with this scope
		}
	}
	if !s.now().Before(scope.Deadline) {
		s.requeue(scope)
		return zero, NewError(CodeTimeout, "callback finished after its deadline")
	}
	s.logs.flush(scope.ctx, scope)
	if outErr != nil {
		return zero, outErr
	}
	return res.value, nil
}

// requeue moves the records of a scope that cannot ship them into the out-of-scope queue, for the
// next scope of the same Kibana.
func (s *Server) requeue(scope *Scope) {
	for _, r := range scope.logs.take() {
		s.logs.write(r, nil, scope.InstanceID)
	}
}

func (s *Server) lifecycle(w http.ResponseWriter, r *http.Request, name string, fn func(context.Context, *Scope) error) {
	var env CallbackEnvelope
	if err := s.readBody(w, r, &env); err != nil {
		writeError(w, err)
		return
	}
	scope, sdkErr := s.openScope(r, &env, "background")
	if sdkErr != nil {
		writeError(w, sdkErr)
		return
	}
	scope.Log.Info(name + " callback from Kibana " + env.Host.InstanceID)
	_, sdkErr = runInScope(s, scope, func(ctx context.Context) (struct{}, error) {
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
	scope, sdkErr := s.openScope(r, &req.CallbackEnvelope, "background")
	if sdkErr != nil {
		writeError(w, sdkErr)
		return
	}
	_, sdkErr = runInScope(s, scope, func(ctx context.Context) (struct{}, error) {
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
	handler, ok := s.plugin.Routes[req.RouteID]
	if !ok {
		if !s.Initialized() {
			writeError(w, NewError(CodeUnavailable, "plugin is not initialized"))
			return
		}
		writeError(w, NewError(CodeNotFound, "no route %q", req.RouteID))
		return
	}
	scope, sdkErr := s.openScope(r, &req.CallbackEnvelope, "request")
	if sdkErr != nil {
		writeError(w, sdkErr)
		return
	}
	res, sdkErr := runInScope(s, scope, func(ctx context.Context) (*Response, error) {
		return handler(ctx, &req.Request, scope)
	})
	if sdkErr != nil {
		writeError(w, sdkErr)
		return
	}
	if res == nil || res.StatusCode < 200 || res.StatusCode > 599 {
		writeError(w, s.internalError(scope.InstanceID, "handler returned an invalid response", fmt.Errorf("%+v", res)))
		return
	}
	writeJSON(w, 200, invokeResponse{Response: res})
}

func (s *Server) runTask(w http.ResponseWriter, r *http.Request) {
	var req TasksRunRequest
	if err := s.readBody(w, r, &req); err != nil {
		writeError(w, err)
		return
	}
	runner, ok := s.plugin.Tasks[req.Task.Type]
	if !ok {
		if !s.Initialized() {
			writeError(w, NewError(CodeUnavailable, "plugin is not initialized"))
			return
		}
		writeError(w, NewError(CodeBadRequest, "unknown task type %q", req.Task.Type))
		return
	}
	scope, sdkErr := s.openScope(r, &req.CallbackEnvelope, "background")
	if sdkErr != nil {
		writeError(w, sdkErr)
		return
	}
	declared := s.plugin.Manifest.TaskStateSchemaVersion(req.Task.Type)
	res, sdkErr := runInScope(s, scope, func(ctx context.Context) (*TaskResult, error) {
		res, err := runner(ctx, &TaskRun{Task: req.Task}, scope)
		if err != nil || declared == 0 {
			return res, err
		}
		return res, checkTaskStateVersion(req.Task, declared, res)
	})
	if sdkErr != nil {
		writeError(w, sdkErr)
		return
	}
	if res == nil {
		res = &TaskResult{}
	}
	if declared != 0 && res.StateSchemaVersion == 0 {
		res.StateSchemaVersion = declared
	}
	writeJSON(w, 200, res)
}

// checkTaskStateVersion enforces the task state version rules of tasks_v1_run for a task type that
// declares stateSchemaVersion: the result is at the declared version, and state stored at another
// version is not kept as is. Kibana tags whatever state it stores with the declared version, so
// keeping older state (a nil State) would mislabel it.
func checkTaskStateVersion(task TaskInstance, declared int, res *TaskResult) error {
	if res != nil && res.StateSchemaVersion != 0 && res.StateSchemaVersion != declared {
		return fmt.Errorf("task %s returned state at version %d; the manifest declares %d", task.Type, res.StateSchemaVersion, declared)
	}
	if task.StateSchemaVersion != declared && (res == nil || res.State == nil) {
		return fmt.Errorf("task %s state is stored at version %d and the manifest declares %d: return the migrated state", task.Type, task.StateSchemaVersion, declared)
	}
	return nil
}

func (s *Server) invokeContract(w http.ResponseWriter, r *http.Request) {
	var req ContractInvokeRequest
	if err := s.readBody(w, r, &req); err != nil {
		writeError(w, err)
		return
	}
	handler, ok := s.plugin.ContractMethods[req.Method]
	if !ok {
		if !s.Initialized() {
			writeError(w, NewError(CodeUnavailable, "plugin is not initialized"))
			return
		}
		writeError(w, NewError(CodeBadRequest, "unknown contract method %q", req.Method))
		return
	}
	kind, _ := s.plugin.Manifest.ContractMethodScope(req.Method)
	scope, sdkErr := s.openScope(r, &req.CallbackEnvelope, kind)
	if sdkErr != nil {
		writeError(w, sdkErr)
		return
	}
	var contractErr *ContractError
	result, sdkErr := runInScope(s, scope, func(ctx context.Context) (any, error) {
		value, err := handler(ctx, req.Args, scope)
		if errors.As(err, &contractErr) {
			return nil, nil // answered below with its status
		}
		var soErr *SavedObjectsError
		if errors.As(err, &soErr) && soErr.StatusCode >= 400 && soErr.StatusCode <= 599 {
			contractErr = &ContractError{Status: soErr.StatusCode, Message: soErr.Message, Code: soErr.Code}
			return nil, nil
		}
		return value, err
	})
	if sdkErr != nil {
		writeError(w, sdkErr)
		return
	}
	if contractErr != nil {
		writeError(w, contractErrorEnvelope(contractErr))
		return
	}
	writeJSON(w, 200, contractInvokeResponse{Result: result})
}

// contractErrorEnvelope renders a method error as the spec asks: `500 internal_error` with the
// method's status in details.status (and details.code, details.object when known). The shell
// rethrows it with that status and message.
func contractErrorEnvelope(e *ContractError) *Error {
	out := NewError(CodeInternalError, "%s", e.Message)
	out.Details = map[string]any{"status": e.Status}
	if e.Code != "" {
		out.Details["code"] = e.Code
	}
	if e.Object != nil {
		out.Details["object"] = e.Object
	}
	return out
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
