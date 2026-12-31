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
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// maxHostResponseBytes bounds what we read from the host (Elasticsearch responses can be large).
const maxHostResponseBytes = 256 << 20

var hostHTTPClient = &http.Client{
	Transport: &http.Transport{
		Proxy:               nil, // the host API is on loopback; never route it through a proxy
		MaxIdleConns:        128,
		MaxIdleConnsPerHost: 64,
		IdleConnTimeout:     30 * time.Second,
	},
}

// Scope is what a handler gets for 1 callback: the caller data from the envelope and the host
// calls allowed in it. It is only valid while the callback runs.
type Scope struct {
	ID        string
	Kind      string // "request" or "background"
	Deadline  time.Time
	Principal *Principal
	Space     string
	RequestID string
	Locale    string
	License   *LicenseSnapshot
	Log       *Logger

	hostURL string
	token   string
	secret  string
	needs   map[string]string

	mu     sync.Mutex
	closed bool
}

func (s *Scope) close() {
	s.mu.Lock()
	s.closed = true
	s.mu.Unlock()
}

func (s *Scope) isClosed() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.closed
}

func (s *Scope) requireModule(module string) error {
	if module == "logging" || module == "config" {
		return nil
	}
	if _, ok := s.needs[module]; !ok {
		return NewError(CodeForbidden, "module %s is not in the manifest needs", module)
	}
	return nil
}

// call performs 1 host operation with the secret and this scope's token.
func (s *Scope) call(ctx context.Context, method, path string, in, out any) error {
	if s.isClosed() {
		return NewError(CodeScopeClosed, "scope %s is closed", s.ID)
	}
	var body io.Reader
	if in != nil {
		payload, err := json.Marshal(in)
		if err != nil {
			return NewError(CodeBadRequest, "encode host request: %v", err)
		}
		body = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(s.hostURL, "/")+path, body)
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
		switch {
		case errors.Is(ctx.Err(), context.DeadlineExceeded):
			return NewError(CodeTimeout, "host call %s: deadline passed", path)
		case ctx.Err() != nil:
			return NewError(CodeAborted, "host call %s: aborted", path)
		default:
			return NewError(CodeUnavailable, "host call %s: %v", path, err)
		}
	}
	defer res.Body.Close()
	payload, err := io.ReadAll(io.LimitReader(res.Body, maxHostResponseBytes))
	if err != nil {
		return NewError(CodeUnavailable, "read host response %s: %v", path, err)
	}
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return decodeErrorEnvelope(res.StatusCode, payload)
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(payload, out); err != nil {
		return NewError(CodeInternalError, "decode host response %s: %v", path, err)
	}
	return nil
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

// Elasticsearch proxies requests through elasticsearch_v1_request.
type Elasticsearch struct {
	scope *Scope
	as    string
}

// Request runs 1 Elasticsearch request. Any HTTP answer from Elasticsearch, 4xx and 5xx included,
// is a response; only transport failures are errors. Use Response.Err for client-style errors.
func (e *Elasticsearch) Request(ctx context.Context, method, path string, query map[string]any, body any) (*ElasticsearchResponse, error) {
	if err := e.scope.requireModule("elasticsearch"); err != nil {
		return nil, err
	}
	in := ElasticsearchRequest{As: e.as, Method: method, Path: path, Querystring: query, Body: body}
	var out ElasticsearchResponse
	if err := e.scope.call(ctx, http.MethodPost, "/v1/elasticsearch@1/request", in, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ResponseError mirrors the official clients' ResponseError: Elasticsearch answered with a status
// of 400 or more.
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
// falls back to error.message renders the same text as the Node runtime.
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
