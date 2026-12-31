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
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// maxHostResponseBytes bounds what we read from the host (Elasticsearch responses can be large).
const maxHostResponseBytes = 256 << 20

// hostHTTPClient keeps a bounded keep-alive pool and never follows redirects: a redirect would
// carry the secret and the scope token to another origin, and the spec says a 3xx is an error.
var hostHTTPClient = &http.Client{
	Transport: &http.Transport{
		Proxy:               nil, // the host API is on loopback; never route it through a proxy
		MaxIdleConns:        64,
		MaxIdleConnsPerHost: 64,
		MaxConnsPerHost:     64,
		IdleConnTimeout:     30 * time.Second,
	},
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// Scope is what a handler gets for 1 callback: the caller data from the envelope and the host
// calls allowed in it. It is only valid while the callback runs: every host call is bound to the
// scope's lifetime (deadline, Kibana closing the connection, the callback returning), whatever ctx
// the handler passes.
type Scope struct {
	ID         string
	Kind       string // "request" or "background"
	Deadline   time.Time
	Principal  *Principal
	Space      string
	RequestID  string
	Locale     string
	License    *LicenseSnapshot
	Task       *TaskScope // task runs only
	InstanceID string     // the Kibana that opened the scope
	Log        *Logger

	hostURL  string
	token    string
	secret   string
	manifest *Manifest
	esMode   string
	logs     *scopeLogs
	now      func() time.Time

	ctx    context.Context // ends when the scope closes
	cancel context.CancelFunc
}

func (s *Scope) close() {
	if s.cancel != nil {
		s.cancel()
	}
}

func (s *Scope) isClosed() bool { return s.ctx != nil && s.ctx.Err() != nil }

func (s *Scope) requireModule(module string) error {
	if module == "logging" || module == "config" {
		return nil
	}
	if s.manifest == nil {
		return NewError(CodeForbidden, "module %s is not in the manifest needs", module)
	}
	need, ok := s.manifest.Needs[module]
	if !ok {
		return NewError(CodeForbidden, "module %s is not in the manifest needs", module)
	}
	// The host answers 403 for an operation of a major other than the negotiated one (the major of
	// the need). Every client here is major 1, so refuse before sending, as the spec asks.
	if v, err := ParseModuleVersion(need); err != nil || v.Major != implementedMajor {
		return NewError(CodeForbidden, "module %s: the manifest needs %s and this runtime implements major %d", module, need, implementedMajor)
	}
	return nil
}

// implementedMajor is the major of every module client in this package. A plugin that needs
// another major of a module gets forbidden from that module's client without a host call.
const implementedMajor = 1

func (s *Scope) clock() time.Time {
	if s.now != nil {
		return s.now()
	}
	return time.Now()
}

// call performs 1 host operation with the secret and this scope's token.
func (s *Scope) call(ctx context.Context, method, path string, in, out any) error {
	if s.isClosed() {
		return NewError(CodeScopeClosed, "scope %s is closed", s.ID)
	}
	if !s.Deadline.IsZero() && !s.clock().Before(s.Deadline) {
		return NewError(CodeTimeout, "scope %s passed its deadline; host call %s not made", s.ID, path)
	}
	callCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	if s.ctx != nil {
		stop := context.AfterFunc(s.ctx, cancel)
		defer stop()
	}
	if !s.Deadline.IsZero() {
		var cancelDeadline context.CancelFunc
		callCtx, cancelDeadline = context.WithDeadline(callCtx, s.Deadline)
		defer cancelDeadline()
	}

	var body io.Reader
	if in != nil {
		payload, err := encodeJSON(in)
		if err != nil {
			return NewError(CodeBadRequest, "encode host request: %v", err)
		}
		body = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(callCtx, method, strings.TrimRight(s.hostURL, "/")+path, body)
	if err != nil {
		return NewError(CodeInternalError, "build host request: %v", err)
	}
	req.Header.Set("authorization", "Bearer "+s.secret)
	req.Header.Set("kbn-sdk-scope", s.token)
	if in != nil {
		req.Header.Set("content-type", "application/json")
	}
	res, err := hostHTTPClient.Do(req)
	if err != nil {
		return s.transportError(callCtx, ctx, path, err)
	}
	defer res.Body.Close()
	payload, err := io.ReadAll(io.LimitReader(res.Body, maxHostResponseBytes))
	if err != nil {
		return s.transportError(callCtx, ctx, path, err)
	}
	if res.StatusCode >= 300 && res.StatusCode < 400 {
		return NewError(CodeInternalError, "host answered %d to %s; redirects are not followed", res.StatusCode, path)
	}
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return decodeErrorEnvelope(res, payload)
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(payload, out); err != nil {
		return NewError(CodeInternalError, "decode host response %s: %v", path, err)
	}
	return nil
}

// transportError maps a failed call. A failed host call is never `unavailable` towards Kibana
// (handlers map errors to internal_error), but the plugin may retry it while the scope is open.
func (s *Scope) transportError(callCtx, handlerCtx context.Context, path string, err error) error {
	switch {
	case s.isClosed() && !s.clock().Before(s.Deadline):
		return NewError(CodeTimeout, "host call %s: scope deadline passed", path)
	case s.isClosed():
		return NewError(CodeAborted, "host call %s: scope closed", path)
	case errors.Is(callCtx.Err(), context.DeadlineExceeded):
		return NewError(CodeTimeout, "host call %s: deadline passed", path)
	case handlerCtx.Err() != nil:
		return NewError(CodeAborted, "host call %s: aborted", path)
	default:
		return NewError(CodeUnavailable, "host call %s: %v", path, err)
	}
}

// HostDescriptor calls host_getDescriptor.
func (s *Scope) HostDescriptor(ctx context.Context) (*HostDescriptor, error) {
	var out HostDescriptor
	if err := s.call(ctx, http.MethodGet, "/v1/host", nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// GetLicense calls licensing_v1_getLicense. Inside a request scope, prefer s.License.
func (s *Scope) GetLicense(ctx context.Context) (*LicenseSnapshot, error) {
	if err := s.requireModule("licensing"); err != nil {
		return nil, err
	}
	var out struct {
		License LicenseSnapshot `json:"license"`
	}
	if err := s.call(ctx, http.MethodPost, "/v1/licensing@1/getLicense", struct{}{}, &out); err != nil {
		return nil, err
	}
	return &out.License, nil
}

// CurrentUser calls identity_v1_getCurrentUser. The user is nil when security is disabled.
func (s *Scope) CurrentUser(ctx context.Context) (*CurrentUser, error) {
	if err := s.requireModule("identity"); err != nil {
		return nil, err
	}
	var out struct {
		User *CurrentUser `json:"user"`
	}
	if err := s.call(ctx, http.MethodPost, "/v1/identity@1/getCurrentUser", struct{}{}, &out); err != nil {
		return nil, err
	}
	return out.User, nil
}

func (s *Scope) writeLogs(ctx context.Context, records []LogRecord) error {
	return s.call(ctx, http.MethodPost, "/v1/logging@1/write", map[string]any{"records": records}, nil)
}

// AsCurrentUser returns an Elasticsearch client that runs requests as the end user (request
// scopes only).
func (s *Scope) AsCurrentUser() *Elasticsearch { return &Elasticsearch{scope: s, as: "currentUser"} }

// AsInternalUser returns an Elasticsearch client for the internal user (needs the
// elasticsearch.internalUser permission).
func (s *Scope) AsInternalUser() *Elasticsearch { return &Elasticsearch{scope: s, as: "internalUser"} }

// AsTaskUser returns an Elasticsearch client for the user who scheduled the task (elasticsearch
// 1.1; task runs with scope.task.hasCredentials only).
func (s *Scope) AsTaskUser() *Elasticsearch { return &Elasticsearch{scope: s, as: "taskUser"} }

// Elasticsearch proxies requests through elasticsearch_v1_request.
type Elasticsearch struct {
	scope *Scope
	as    string
}

type ElasticsearchRequest struct {
	As             string          `json:"as"`
	Method         string          `json:"method"`
	Path           string          `json:"path"`
	Querystring    map[string]any  `json:"querystring,omitempty"`
	Body           any             `json:"body,omitempty"`
	BulkBody       []any           `json:"bulkBody,omitempty"`
	ProjectRouting *ProjectRouting `json:"projectRouting,omitempty"` // elasticsearch 1.2
	SecondaryAuth  bool            `json:"secondaryAuth,omitempty"`  // elasticsearch 1.2
}

// ProjectRouting is {mode: space} or {mode: expression, value}.
type ProjectRouting struct {
	Mode  string `json:"mode"`
	Value string `json:"value,omitempty"`
}

type ElasticsearchResponse struct {
	StatusCode int               `json:"statusCode"`
	Headers    map[string]string `json:"headers"`
	Body       json.RawMessage   `json:"body,omitempty"`
}

// Request runs 1 Elasticsearch request. Any HTTP answer from Elasticsearch, 4xx and 5xx included,
// is a response; only transport failures are errors. Use Response.Err for client-style errors.
func (e *Elasticsearch) Request(ctx context.Context, method, path string, query map[string]any, body any) (*ElasticsearchResponse, error) {
	return e.Do(ctx, ElasticsearchRequest{Method: method, Path: path, Querystring: query, Body: body})
}

// Do runs a request with every option (bulkBody, projectRouting, secondaryAuth). As is set by the
// client.
func (e *Elasticsearch) Do(ctx context.Context, in ElasticsearchRequest) (*ElasticsearchResponse, error) {
	if err := e.scope.requireModule("elasticsearch"); err != nil {
		return nil, err
	}
	if e.scope.esMode != "" && e.scope.esMode != "proxy" {
		return nil, NewError(CodeNotAvailable, "elasticsearch mode %q is not supported by this runtime", e.scope.esMode)
	}
	in.As = e.as
	var out ElasticsearchResponse
	if err := e.scope.call(ctx, http.MethodPost, "/v1/elasticsearch@1/request", in, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ResponseError mirrors the official clients' ResponseError: Elasticsearch answered with a status
// of 400 or more (a convention, see the README's porting notes).
type ResponseError struct {
	StatusCode int
	Body       json.RawMessage
	message    string
}

func (e *ResponseError) Error() string { return e.message }

// Err returns a ResponseError when the status is 400 or more, otherwise nil.
func (r *ElasticsearchResponse) Err() *ResponseError {
	if r.StatusCode < 400 {
		return nil
	}
	return &ResponseError{StatusCode: r.StatusCode, Body: r.Body, message: responseErrorMessage(r.Body)}
}

// responseErrorMessage builds the message @elastic/transport puts on a ResponseError, so code that
// falls back to error.message renders the same text as the Node runtime. (Not normative; kept for
// end-user parity of ported plugins.)
func responseErrorMessage(body json.RawMessage) string {
	type cause struct {
		Type   json.RawMessage `json:"type"`
		Reason json.RawMessage `json:"reason"`
	}
	var parsed struct {
		Error *struct {
			Type      json.RawMessage `json:"type"`
			CausedBy  json.RawMessage `json:"caused_by"`
			RootCause []cause         `json:"root_cause"`
		} `json:"error"`
	}
	trimmed := bytes.TrimSpace(body)
	isObject := len(trimmed) > 0 && trimmed[0] == '{'
	if isObject && json.Unmarshal(trimmed, &parsed) == nil && parsed.Error != nil && !isNullish(parsed.Error.Type) {
		message := jsString(parsed.Error.Type)
		var c cause
		if bytes.HasPrefix(bytes.TrimSpace(parsed.Error.CausedBy), []byte("{")) && json.Unmarshal(parsed.Error.CausedBy, &c) == nil {
			message += fmt.Sprintf("\n\tCaused by:\n\t\t%s: %s", jsString(c.Type), jsString(c.Reason))
		}
		if len(parsed.Error.RootCause) > 0 {
			message += "\n\tRoot causes:"
			for _, c := range parsed.Error.RootCause {
				message += fmt.Sprintf("\n\t\t%s: %s", jsString(c.Type), jsString(c.Reason))
			}
		}
		return message
	}
	if isObject || (len(trimmed) > 0 && trimmed[0] == '[') {
		return string(trimmed)
	}
	if isNullish(trimmed) {
		return "Response Error"
	}
	return jsString(trimmed)
}

func isNullish(raw json.RawMessage) bool {
	t := bytes.TrimSpace(raw)
	return len(t) == 0 || string(t) == "null"
}

// jsString renders a JSON value the way a JavaScript template literal does.
func jsString(raw json.RawMessage) string {
	t := bytes.TrimSpace(raw)
	if len(t) == 0 {
		return "undefined"
	}
	var s string
	if t[0] == '"' && json.Unmarshal(t, &s) == nil {
		return s
	}
	if t[0] == '{' {
		return "[object Object]"
	}
	return string(t)
}
