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
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const testSecret = "0123456789abcdef0123456789abcdef0123456789a"
const testToken = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

var testManifest = []byte(`{
  "id": "testPlugin", "version": "1.2.3", "protocol": 1,
  "needs": {"http.routes": "1.0", "elasticsearch": "1.1", "tasks": "1.0", "contract": "1.0",
            "savedObjects.client": "1.0", "telemetry": "1.0", "featureFlags": "1.0"},
  "events": [],
  "contributes": {
    "routes": [
      {"id": "echo", "method": "post", "path": "/api/testPlugin/echo", "security": {"authz": {"enabled": false, "reason": "test"}}},
      {"id": "es", "method": "get", "path": "/api/testPlugin/es", "security": {"authz": {"enabled": false, "reason": "test"}}},
      {"id": "slow", "method": "get", "path": "/api/testPlugin/slow", "security": {"authz": {"enabled": false, "reason": "test"}}},
      {"id": "boom", "method": "get", "path": "/api/testPlugin/boom", "security": {"authz": {"enabled": false, "reason": "test"}}},
      {"id": "detached", "method": "get", "path": "/api/testPlugin/detached", "security": {"authz": {"enabled": false, "reason": "test"}}}
    ],
    "tasks": [{"type": "testPlugin:count", "title": "Count"}],
    "contractMethods": [{"name": "sum", "scope": "background"}, {"name": "whoami", "scope": "request"}]
  }
}`)

// fakeHost records host calls and answers them like platformSdkHost. Tests override answers per
// path with handle.
type fakeHost struct {
	*httptest.Server
	mu       sync.Mutex
	calls    []hostCall
	handlers map[string]http.HandlerFunc
}

type hostCall struct {
	path, auth, scope string
	body              json.RawMessage
}

func newFakeHost(t *testing.T) *fakeHost {
	h := &fakeHost{handlers: map[string]http.HandlerFunc{}}
	h.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		h.mu.Lock()
		h.calls = append(h.calls, hostCall{r.URL.Path, r.Header.Get("authorization"), r.Header.Get("kbn-sdk-scope"), body})
		custom := h.handlers[r.URL.Path]
		h.mu.Unlock()
		w.Header().Set("content-type", "application/json")
		if custom != nil {
			r.Body = io.NopCloser(bytes.NewReader(body))
			custom(w, r)
			return
		}
		switch r.URL.Path {
		case "/v1/elasticsearch@1/request":
			_, _ = io.WriteString(w, `{"statusCode":404,"headers":{},"body":{"error":{"type":"index_not_found_exception","reason":"no such index [x]"}}}`)
		case "/v1/logging@1/write":
			_, _ = io.WriteString(w, `{"accepted":1}`)
		default:
			w.WriteHeader(404)
			_, _ = io.WriteString(w, `{"error":{"code":"not_found","message":"no"}}`)
		}
	}))
	t.Cleanup(h.Close)
	return h
}

func (h *fakeHost) handle(path string, fn http.HandlerFunc) {
	h.mu.Lock()
	h.handlers[path] = fn
	h.mu.Unlock()
}

func (h *fakeHost) recorded(path string) []hostCall {
	h.mu.Lock()
	defer h.mu.Unlock()
	var out []hostCall
	for _, c := range h.calls {
		if path == "" || c.path == path {
			out = append(out, c)
		}
	}
	return out
}

func testPlugin(t *testing.T) *Plugin {
	t.Helper()
	m, err := ParseManifest(testManifest)
	if err != nil {
		t.Fatal(err)
	}
	var setups atomic.Int32
	return &Plugin{
		Manifest: m,
		Setup: func(SetupContext) error {
			if setups.Add(1) > 1 {
				return errors.New("setup ran twice")
			}
			return nil
		},
		Routes: map[string]RouteHandler{
			"echo": func(ctx context.Context, req *Request, scope *Scope) (*Response, error) {
				scope.Log.Info("echo " + scope.ID)
				return JSON(201, map[string]any{"got": req.Body, "user": scope.Principal.Username}), nil
			},
			"es": func(ctx context.Context, req *Request, scope *Scope) (*Response, error) {
				res, err := scope.AsCurrentUser().Request(ctx, "GET", "/x/_search", map[string]any{"size": 1}, nil)
				if err != nil {
					return nil, err
				}
				esErr := res.Err()
				return ErrorResponse(esErr.StatusCode, esErr.Error(), nil), nil
			},
			"slow": func(ctx context.Context, req *Request, scope *Scope) (*Response, error) {
				<-ctx.Done()
				return nil, ctx.Err()
			},
			"boom": func(ctx context.Context, req *Request, scope *Scope) (*Response, error) {
				panic("boom")
			},
			// Ignores ctx on purpose: the scope must still bound its host calls.
			"detached": func(_ context.Context, req *Request, scope *Scope) (*Response, error) {
				_, err := scope.AsCurrentUser().Request(context.Background(), "GET", "/", nil, nil)
				return nil, err
			},
		},
		Tasks: map[string]TaskRunner{
			"testPlugin:count": func(ctx context.Context, run *TaskRun, scope *Scope) (*TaskResult, error) {
				var state struct{ Count int }
				if err := run.DecodeState(&state); err != nil {
					return nil, err
				}
				if scope.Task == nil || scope.Task.ID != run.Task.ID {
					return nil, errors.New("no scope.task")
				}
				return &TaskResult{State: map[string]any{"Count": state.Count + 1}}, nil
			},
		},
		ContractMethods: map[string]ContractHandler{
			"sum": func(ctx context.Context, args []json.RawMessage, scope *Scope) (any, error) {
				total := 0
				for _, a := range args {
					var n int
					if err := json.Unmarshal(a, &n); err != nil {
						return nil, &ContractError{Status: 400, Message: "not a number", Code: "not_a_number"}
					}
					total += n
				}
				return total, nil
			},
			"whoami": func(ctx context.Context, args []json.RawMessage, scope *Scope) (any, error) {
				return scope.Principal.Username, nil
			},
		},
	}
}

func newTestServerWith(t *testing.T, plugin *Plugin, transport string) (*Server, *httptest.Server, *syncBuffer) {
	t.Helper()
	stdout := &syncBuffer{}
	srv, err := NewServer(plugin, testSecret, Options{Stdout: stdout, LogTransport: transport})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv)
	t.Cleanup(ts.Close)
	return srv, ts, stdout
}

func newTestServer(t *testing.T, transport string) (*Server, *httptest.Server, *syncBuffer) {
	return newTestServerWith(t, testPlugin(t), transport)
}

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.String()
}

func do(t *testing.T, ts *httptest.Server, method, path, auth string, body any) (int, string) {
	t.Helper()
	var r io.Reader
	if body != nil {
		if raw, ok := body.(string); ok {
			r = strings.NewReader(raw)
		} else {
			payload, _ := encodeJSON(body) // like JSON.stringify: no HTML escaping
			r = bytes.NewReader(payload)
		}
	}
	req, _ := http.NewRequest(method, ts.URL+path, r)
	if auth != "" {
		req.Header.Set("authorization", auth)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	payload, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(payload)
}

func initBodyFor(instance string, dev bool, config any, modules map[string]string, stdoutCaptured bool) map[string]any {
	return map[string]any{
		"pluginId": "testPlugin", "protocol": 1, "modules": modules, "config": config, "logLevel": "info",
		"stdoutCaptured": stdoutCaptured,
		"host": map[string]any{"protocol": []int{1}, "modules": map[string]any{}, "info": map[string]any{
			"kibanaVersion": "9.7.0", "buildFlavor": "traditional", "dev": dev, "instanceId": instance,
		}},
	}
}

func initBody(config any, modules map[string]string) map[string]any {
	return initBodyFor("kb-1", false, config, modules, false)
}

var okModules = map[string]string{
	"http.routes": "1.1", "elasticsearch": "1.3", "tasks": "1.0", "contract": "1.0",
	"savedObjects.client": "1.1", "telemetry": "1.0", "featureFlags": "1.0",
}

var scopeSeq atomic.Int64

func envelopeFor(host, instance string, deadline time.Time, kind string) map[string]any {
	return map[string]any{
		"host": map[string]any{"url": host, "protocol": 1, "instanceId": instance},
		"scope": map[string]any{
			"id": fmt.Sprintf("s%d", scopeSeq.Add(1)), "token": testToken, "kind": kind, "deadline": deadline.UnixMilli(),
			"principal": map[string]any{"username": "elastic"}, "locale": "en",
			"elasticsearch": map[string]any{"mode": "proxy"},
		},
	}
}

func envelope(host string, deadline time.Time, kind string) map[string]any {
	return envelopeFor(host, "kb-1", deadline, kind)
}

func invokeBody(host, route string, deadline time.Time) map[string]any {
	env := envelope(host, deadline, "request")
	env["routeId"] = route
	env["request"] = map[string]any{"method": "post", "path": "/x", "params": map[string]any{}, "query": map[string]any{"a": []string{"1", "2"}}, "body": map[string]any{"a": "<b>"}, "headers": map[string]any{"user-agent": "t"}}
	return env
}

const bearer = "Bearer " + testSecret

func TestHealthAndAuth(t *testing.T) {
	_, ts, _ := newTestServer(t, "")
	status, body := do(t, ts, "GET", "/v1/health", "", nil)
	if status != 200 || body != `{"status":"ok","pluginId":"testPlugin","version":"1.2.3","protocol":1,"initialized":false}` {
		t.Fatalf("%d %s", status, body)
	}
	unauthorized := `{"error":{"code":"unauthorized","message":"unauthorized","statusCode":401}}`
	for _, auth := range []string{
		"", "Bearer nope", "Basic " + testSecret, testSecret, "Bearer " + testSecret + "x",
		"Bearer  " + testSecret, // 2 spaces (G11: exactly 1)
		"Bearer\t" + testSecret, // (trailing whitespace is trimmed by HTTP parsers on both sides)
	} {
		if status, body := do(t, ts, "GET", "/v1/manifest", auth, nil); status != 401 || body != unauthorized {
			t.Errorf("auth %q: %d %s", auth, status, body)
		}
	}
	for _, auth := range []string{bearer, "bearer " + testSecret, "BEARER " + testSecret} {
		if status, _ := do(t, ts, "GET", "/v1/manifest", auth, nil); status != 200 {
			t.Errorf("auth %q: %d", auth, status)
		}
	}
	if status, body := do(t, ts, "GET", "/v1/nope", bearer, nil); status != 404 || !strings.Contains(body, `"code":"not_found"`) {
		t.Errorf("%d %s", status, body)
	}
}

func TestAuthBeforeBody(t *testing.T) {
	_, ts, _ := newTestServer(t, "")
	// A body that never ends: the server must answer 401 from the headers alone.
	pr, pw := io.Pipe()
	defer pw.Close()
	req, _ := http.NewRequest("POST", ts.URL+"/v1/init", pr)
	req.Header.Set("authorization", "Bearer wrong")
	done := make(chan int, 1)
	go func() {
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			done <- -1
			return
		}
		res.Body.Close()
		done <- res.StatusCode
	}()
	select {
	case status := <-done:
		if status != 401 {
			t.Fatalf("status %d", status)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("server waited for the body before authenticating")
	}
}

// G7: an authenticated caller that dribbles its body is cut off.
func TestBodyReadTimeout(t *testing.T) {
	srv, ts, _ := newTestServer(t, "")
	srv.bodyTimeout = 200 * time.Millisecond
	pr, pw := io.Pipe()
	defer pw.Close()
	req, _ := http.NewRequest("POST", ts.URL+"/v1/init", pr)
	req.Header.Set("authorization", bearer)
	done := make(chan int, 1)
	go func() {
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			done <- -1
			return
		}
		res.Body.Close()
		done <- res.StatusCode
	}()
	_, _ = pw.Write([]byte(`{"pluginId":`))
	select {
	case status := <-done:
		if status == 200 {
			t.Fatalf("status %d", status)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("a slow body kept the connection open")
	}
}

func TestInit(t *testing.T) {
	srv, ts, _ := newTestServer(t, "")
	if status, body := do(t, ts, "POST", "/v1/init", bearer, initBody(map[string]any{"a": 1, "b": []int{1}}, okModules)); status != 200 || body != `{"ok":true}` {
		t.Fatalf("%d %s", status, body)
	}
	if !srv.Initialized() {
		t.Fatal("not initialized")
	}
	// Same config with other key order: a no-op (setup does not run again).
	if status, body := do(t, ts, "POST", "/v1/init", bearer, initBody(map[string]any{"b": []int{1}, "a": 1}, okModules)); status != 200 {
		t.Fatalf("%d %s", status, body)
	}
	if status, body := do(t, ts, "POST", "/v1/init", bearer, initBody(map[string]any{"a": 2}, okModules)); status != 503 || !strings.Contains(body, `"code":"incompatible"`) {
		t.Fatalf("different config: %d %s", status, body)
	}
}

func TestInitIncompatible(t *testing.T) {
	_, ts, _ := newTestServer(t, "")
	lower := map[string]string{}
	for k, v := range okModules {
		lower[k] = v
	}
	lower["elasticsearch"] = "1.0"
	other := map[string]string{"http.routes": "1.0", "elasticsearch": "2.1"}
	for _, modules := range []map[string]string{lower, other, {"http.routes": "1.0"}} {
		status, body := do(t, ts, "POST", "/v1/init", bearer, initBody(map[string]any{}, modules))
		if status != 503 || !strings.Contains(body, `"code":"incompatible"`) {
			t.Errorf("%v: %d %s", modules, status, body)
		}
	}
	wrongID := initBody(map[string]any{}, okModules)
	wrongID["pluginId"] = "other"
	if status, _ := do(t, ts, "POST", "/v1/init", bearer, wrongID); status != 503 {
		t.Errorf("wrong plugin id: %d", status)
	}
	if status, _ := do(t, ts, "GET", "/v1/health", "", nil); status != 200 {
		t.Fatal("health")
	}
}

// G9: names match case-sensitively and duplicate names are refused.
func TestInitStrictJSON(t *testing.T) {
	_, ts, _ := newTestServer(t, "")
	if status, body := do(t, ts, "POST", "/v1/init", bearer, `{"PLUGINID":"testPlugin","PROTOCOL":1}`); status != 503 || !strings.Contains(body, "incompatible") {
		t.Fatalf("upper-case names: %d %s", status, body)
	}
	if status, body := do(t, ts, "POST", "/v1/init", bearer, `{"pluginId":"x","pluginId":"testPlugin"}`); status != 400 {
		t.Fatalf("duplicate names: %d %s", status, body)
	}
	// A lone surrogate (Kibana forwards them from end-user bodies) is not a reason to refuse.
	host := newFakeHost(t)
	do(t, ts, "POST", "/v1/init", bearer, initBody(nil, okModules))
	body := invokeBody(host.URL, "echo", time.Now().Add(time.Minute))
	payload, _ := encodeJSON(body)
	payload = bytes.Replace(payload, []byte(`"<b>"`), []byte(`"\ud800"`), 1)
	if status, out := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, string(payload)); status != 200 {
		t.Fatalf("lone surrogate: %d %s", status, out)
	}
}

// G3: health answers while setup runs, and a second init waits for the first.
func TestHealthDuringSlowSetup(t *testing.T) {
	plugin := testPlugin(t)
	release := make(chan struct{})
	plugin.Setup = func(SetupContext) error { <-release; return nil }
	_, ts, _ := newTestServerWith(t, plugin, "")
	initDone := make(chan int, 1)
	go func() {
		status, _ := do(t, ts, "POST", "/v1/init", bearer, initBody(nil, okModules))
		initDone <- status
	}()
	time.Sleep(50 * time.Millisecond)
	start := time.Now()
	status, body := do(t, ts, "GET", "/v1/health", "", nil)
	if status != 200 || !strings.Contains(body, `"initialized":false`) || time.Since(start) > 500*time.Millisecond {
		t.Fatalf("health during setup: %d %s after %s", status, body, time.Since(start))
	}
	if status, _ := do(t, ts, "GET", "/v1/manifest", bearer, nil); status != 200 {
		t.Fatalf("manifest during setup: %d", status)
	}
	host := newFakeHost(t)
	if status, body := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "echo", time.Now().Add(time.Minute))); status != 503 || !strings.Contains(body, "unavailable") {
		t.Fatalf("invoke during setup: %d %s", status, body)
	}
	close(release)
	if status := <-initDone; status != 200 {
		t.Fatalf("init %d", status)
	}
}

func TestCallbacksBeforeInitAreUnavailable(t *testing.T) {
	host := newFakeHost(t)
	_, ts, _ := newTestServer(t, "")
	for path, body := range map[string]any{
		"/v1/http.routes@1/invoke": invokeBody(host.URL, "echo", time.Now().Add(time.Minute)),
		"/v1/start":                envelope(host.URL, time.Now().Add(time.Minute), "background"),
		"/v1/tasks@1/run":          taskBody(host.URL, "testPlugin:count", `{}`),
		"/v1/contract@1/invoke":    contractBody(host.URL, "sum", "background", 1),
	} {
		if status, out := do(t, ts, "POST", path, bearer, body); status != 503 || !strings.Contains(out, `"code":"unavailable"`) {
			t.Errorf("%s: %d %s", path, status, out)
		}
	}
}

func initialized(t *testing.T, transport string) (*fakeHost, *httptest.Server, *syncBuffer) {
	host := newFakeHost(t)
	_, ts, stdout := newTestServer(t, transport)
	if status, body := do(t, ts, "POST", "/v1/init", bearer, initBody(map[string]any{}, okModules)); status != 200 {
		t.Fatalf("init %d %s", status, body)
	}
	return host, ts, stdout
}

func TestInvoke(t *testing.T) {
	host, ts, _ := initialized(t, "")
	status, body := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "echo", time.Now().Add(time.Minute)))
	if status != 200 || body != `{"response":{"statusCode":201,"body":{"got":{"a":"<b>"},"user":"elastic"}}}` {
		t.Fatalf("%d %s", status, body)
	}
	status, body = do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "nope", time.Now().Add(time.Minute)))
	if status != 404 || !strings.Contains(body, `"code":"not_found"`) {
		t.Fatalf("unknown route: %d %s", status, body)
	}
	// Prototype-like ids are just unknown keys.
	if status, _ := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "__proto__", time.Now().Add(time.Minute))); status != 404 {
		t.Fatalf("__proto__: %d", status)
	}
	wrongKind := invokeBody(host.URL, "echo", time.Now().Add(time.Minute))
	wrongKind["scope"].(map[string]any)["kind"] = "background"
	if status, _ := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, wrongKind); status != 400 {
		t.Fatalf("background scope for invoke: %d", status)
	}
}

func TestRequestValues(t *testing.T) {
	var req Request
	if err := json.Unmarshal([]byte(`{"query":{"a":"1","b":["2","3"]},"headers":{"user-agent":"x"}}`), &req); err != nil {
		t.Fatal(err)
	}
	if req.Query.Get("a") != "1" || len(req.Query["b"]) != 2 || req.Headers.Get("user-agent") != "x" {
		t.Fatalf("%+v", req)
	}
	out, _ := encodeJSON(Response{StatusCode: 200, Headers: Values{"vary": {"a", "b"}, "etag": {"x"}}})
	if string(out) != `{"statusCode":200,"headers":{"etag":"x","vary":["a","b"]}}` {
		t.Fatalf("%s", out)
	}
}

func TestInvokeCallsHostWithSecretAndScope(t *testing.T) {
	host, ts, _ := initialized(t, "")
	status, body := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "es", time.Now().Add(time.Minute)))
	if status != 200 || body != `{"response":{"statusCode":404,"body":{"message":"index_not_found_exception"}}}` {
		t.Fatalf("%d %s", status, body)
	}
	calls := host.recorded("/v1/elasticsearch@1/request")
	if len(calls) != 1 {
		t.Fatalf("calls %+v", calls)
	}
	c := calls[0]
	if c.auth != bearer || c.scope != testToken {
		t.Fatalf("call %+v", c)
	}
	if string(c.body) != `{"as":"currentUser","method":"GET","path":"/x/_search","querystring":{"size":1}}` {
		t.Fatalf("body %s", c.body)
	}
}

// G1: a 3xx from the host is an error and is not followed (the secret and the token stay home).
func TestHostRedirectIsNotFollowed(t *testing.T) {
	host, ts, _ := initialized(t, "")
	var leaked atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("authorization") != "" || r.Header.Get("kbn-sdk-scope") != "" {
			leaked.Add(1)
		}
		_, _ = io.WriteString(w, `{"statusCode":200,"headers":{},"body":{}}`)
	}))
	defer other.Close()
	for _, code := range []int{301, 302, 307, 308} {
		host.handle("/v1/elasticsearch@1/request", func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, other.URL+"/v1/elasticsearch@1/request", code)
		})
		status, body := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "es", time.Now().Add(time.Minute)))
		if status != 500 || !strings.Contains(body, "internal_error") {
			t.Errorf("%d: %d %s", code, status, body)
		}
	}
	if leaked.Load() != 0 {
		t.Fatalf("credentials reached the redirect target %d times", leaked.Load())
	}
}

func TestDeadline(t *testing.T) {
	host, ts, _ := initialized(t, "")
	status, body := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "es", time.Now().Add(-time.Second)))
	if status != 504 || !strings.Contains(body, `"code":"timeout"`) {
		t.Fatalf("passed deadline: %d %s", status, body)
	}
	if n := len(host.recorded("/v1/elasticsearch@1/request")); n != 0 {
		t.Fatalf("a host call went out after the deadline (%d)", n)
	}
	start := time.Now()
	status, body = do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "slow", time.Now().Add(200*time.Millisecond)))
	if status != 504 || !strings.Contains(body, `"code":"timeout"`) {
		t.Fatalf("slow handler: %d %s", status, body)
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("took %s", elapsed)
	}
}

// G4: a host call made with context.Background() still ends at the scope deadline.
func TestHostCallBoundToScope(t *testing.T) {
	host, ts, _ := initialized(t, "")
	callEnded := make(chan struct{})
	host.handle("/v1/elasticsearch@1/request", func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done() // the runtime must hang up
		close(callEnded)
	})
	start := time.Now()
	status, body := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "detached", time.Now().Add(300*time.Millisecond)))
	if status != 504 {
		t.Fatalf("%d %s", status, body)
	}
	select {
	case <-callEnded:
	case <-time.After(2 * time.Second):
		t.Fatal("the host call outlived its scope")
	}
	if time.Since(start) > 2*time.Second {
		t.Fatalf("took %s", time.Since(start))
	}
}

func TestAbortWhenKibanaCloses(t *testing.T) {
	plugin := testPlugin(t)
	aborted := make(chan error, 1)
	plugin.Routes["slow"] = func(ctx context.Context, req *Request, scope *Scope) (*Response, error) {
		<-ctx.Done()
		aborted <- ctx.Err()
		return nil, ctx.Err()
	}
	_, ts, _ := newTestServerWith(t, plugin, "")
	if status, _ := do(t, ts, "POST", "/v1/init", bearer, initBody(nil, okModules)); status != 200 {
		t.Fatal("init")
	}
	ctx, cancel := context.WithCancel(context.Background())
	payload, _ := json.Marshal(invokeBody("http://127.0.0.1:1", "slow", time.Now().Add(time.Minute)))
	req, _ := http.NewRequestWithContext(ctx, "POST", ts.URL+"/v1/http.routes@1/invoke", bytes.NewReader(payload))
	req.Header.Set("authorization", bearer)
	go func() {
		time.Sleep(100 * time.Millisecond)
		cancel()
	}()
	_, _ = http.DefaultClient.Do(req)
	select {
	case err := <-aborted:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("ctx err %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("handler was not aborted when the connection closed")
	}
}

// G6: a scope id is unique while open.
func TestDuplicateScopeID(t *testing.T) {
	plugin := testPlugin(t)
	entered := make(chan struct{}, 1)
	release := make(chan struct{})
	plugin.Routes["slow"] = func(ctx context.Context, req *Request, scope *Scope) (*Response, error) {
		entered <- struct{}{}
		<-release
		return OK(nil), nil
	}
	host := newFakeHost(t)
	_, ts, _ := newTestServerWith(t, plugin, "")
	do(t, ts, "POST", "/v1/init", bearer, initBody(nil, okModules))
	first := invokeBody(host.URL, "slow", time.Now().Add(time.Minute))
	firstDone := make(chan int, 1)
	go func() { status, _ := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, first); firstDone <- status }()
	<-entered
	second := invokeBody(host.URL, "echo", time.Now().Add(time.Minute))
	second["scope"] = first["scope"]
	if status, body := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, second); status != 400 || !strings.Contains(body, "already open") {
		t.Fatalf("duplicate: %d %s", status, body)
	}
	close(release)
	if status := <-firstDone; status != 200 {
		t.Fatalf("first: %d", status)
	}
	// Closed again: the id may be reused.
	if status, _ := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, second); status != 200 {
		t.Fatalf("reuse after close: %d", status)
	}
}

func TestHandlerPanicIsInternalError(t *testing.T) {
	host, ts, _ := initialized(t, "")
	status, body := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "boom", time.Now().Add(time.Minute)))
	if status != 500 || !strings.Contains(body, `"code":"internal_error"`) || strings.Contains(body, "stack") {
		t.Fatalf("%d %s", status, body)
	}
}

// G8: per-Kibana state. Only the Kibana in dev mode gets stacks.
func TestPerInstanceState(t *testing.T) {
	host := newFakeHost(t)
	_, ts, _ := newTestServer(t, "")
	do(t, ts, "POST", "/v1/init", bearer, initBodyFor("kb-dev", true, nil, okModules, false))
	do(t, ts, "POST", "/v1/init", bearer, initBodyFor("kb-prod", false, nil, okModules, false))
	for instance, wantStack := range map[string]bool{"kb-dev": true, "kb-prod": false, "kb-unknown": false} {
		env := envelopeFor(host.URL, instance, time.Now().Add(time.Minute), "request")
		env["routeId"] = "boom"
		env["request"] = map[string]any{"method": "get", "path": "/", "params": map[string]any{}, "query": map[string]any{}, "body": nil, "headers": map[string]any{}}
		status, body := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, env)
		if status != 500 || strings.Contains(body, `"stack"`) != wantStack {
			t.Errorf("%s: %d %s", instance, status, body)
		}
	}
}

func TestEvents(t *testing.T) {
	host, ts, _ := initialized(t, "")
	env := envelope(host.URL, time.Now().Add(time.Minute), "background")
	env["events"] = []any{map[string]any{"type": "licensing.changed", "data": map[string]any{}}}
	if status, body := do(t, ts, "POST", "/v1/events", bearer, env); status != 400 || !strings.Contains(body, `"code":"bad_request"`) {
		t.Fatalf("%d %s", status, body)
	}
	for _, path := range []string{"/v1/start", "/v1/start", "/v1/stop"} {
		if status, body := do(t, ts, "POST", path, bearer, envelope(host.URL, time.Now().Add(time.Minute), "background")); status != 200 || body != `{"ok":true}` {
			t.Fatalf("%s: %d %s", path, status, body)
		}
	}
}

func TestBodyLimit(t *testing.T) {
	_, ts, _ := newTestServer(t, "")
	big := strings.Repeat("x", 33<<20)
	req, _ := http.NewRequest("POST", ts.URL+"/v1/init", strings.NewReader(`{"config":"`+big+`"}`))
	req.Header.Set("authorization", bearer)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 413 {
		t.Fatalf("status %d", res.StatusCode)
	}
}

func shippedRecords(t *testing.T, calls []hostCall) [][]LogRecord {
	var out [][]LogRecord
	for _, c := range calls {
		var in struct{ Records []LogRecord }
		if err := json.Unmarshal(c.body, &in); err != nil {
			t.Fatal(err)
		}
		out = append(out, in.Records)
	}
	return out
}

// G5: each scope ships its own records with its own token; out-of-scope records go with the next
// scope. stdoutCaptured false selects host transport.
func TestLogsShipPerScope(t *testing.T) {
	host, ts, stdout := initialized(t, "")
	tokens := []string{"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB", "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC"}
	var wg sync.WaitGroup
	for _, token := range tokens {
		wg.Add(1)
		go func(token string) {
			defer wg.Done()
			body := invokeBody(host.URL, "echo", time.Now().Add(time.Minute))
			body["scope"].(map[string]any)["token"] = token
			if status, _ := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, body); status != 200 {
				t.Error("invoke")
			}
		}(token)
	}
	wg.Wait()
	calls := host.recorded("/v1/logging@1/write")
	if len(calls) != 2 {
		t.Fatalf("writes %d", len(calls))
	}
	records := shippedRecords(t, calls)
	initRecords := 0
	for i, c := range calls {
		for _, r := range records[i] {
			switch {
			case strings.HasPrefix(r.Message, "echo "):
				scopeID := strings.TrimPrefix(r.Message, "echo ")
				if r.ScopeID != scopeID {
					t.Errorf("record of %s carries scope id %s", scopeID, r.ScopeID)
				}
				if c.scope != tokens[0] && c.scope != tokens[1] {
					t.Errorf("token %s", c.scope)
				}
			case strings.HasPrefix(r.Message, "initialized by"):
				initRecords++
			}
		}
	}
	if initRecords != 1 {
		t.Fatalf("the out-of-scope init record shipped %d times", initRecords)
	}
	if strings.Contains(stdout.String(), `"type":"log"`) {
		t.Fatalf("host transport wrote log lines to stdout: %s", stdout.String())
	}
}

func TestLogsStdoutTransport(t *testing.T) {
	host := newFakeHost(t)
	_, ts, stdout := newTestServer(t, "")
	do(t, ts, "POST", "/v1/init", bearer, initBodyFor("kb-1", false, nil, okModules, true))
	do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "echo", time.Now().Add(time.Minute)))
	if n := len(host.recorded("/v1/logging@1/write")); n != 0 {
		t.Fatalf("stdout transport shipped %d writes", n)
	}
	out := stdout.String()
	if !strings.Contains(out, `{"type":"log","@timestamp":`) || !strings.Contains(out, `"message":"echo s`) || strings.Contains(out, testToken) {
		t.Fatalf("stdout %s", out)
	}
	// KBN_SDK_LOG_TRANSPORT wins over init.
	host2 := newFakeHost(t)
	_, ts2, stdout2 := newTestServer(t, "stdout")
	do(t, ts2, "POST", "/v1/init", bearer, initBodyFor("kb-1", false, nil, okModules, false))
	do(t, ts2, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host2.URL, "echo", time.Now().Add(time.Minute)))
	if len(host2.recorded("/v1/logging@1/write")) != 0 || !strings.Contains(stdout2.String(), `"message":"echo s`) {
		t.Fatalf("env transport ignored: %s", stdout2.String())
	}
}

func TestLogLevelMostVerbose(t *testing.T) {
	s := newLogSink(io.Discard, nil, "")
	if s.enabled("debug") || !s.enabled("info") {
		t.Fatal("default level is info")
	}
	s.applyInit("a", "error", true)
	if s.enabled("warn") {
		t.Fatal("level error")
	}
	s.applyInit("b", "debug", true)
	if !s.enabled("debug") || s.enabled("trace") {
		t.Fatal("most verbose of error and debug is debug")
	}
}

func TestPendingQueueIsBounded(t *testing.T) {
	s := newLogSink(io.Discard, nil, "host")
	for i := 0; i < maxPendingRecords+5; i++ {
		s.write(LogRecord{Message: fmt.Sprint(i)}, nil, "")
	}
	records := s.takePending("a")
	if len(records) != maxPendingRecords+1 || records[0].Message != "5" || !strings.Contains(records[len(records)-1].Message, "dropped 5") {
		t.Fatalf("%d %+v", len(records), records[0])
	}
}

// Records logged outside a scope for 1 Kibana (setup during its init) wait for a scope of that
// Kibana; untagged records go with any Kibana's next scope.
func TestPendingRecordsFollowTheirKibana(t *testing.T) {
	s := newLogSink(io.Discard, nil, "host")
	s.write(LogRecord{Message: "setup on a"}, nil, "a")
	s.write(LogRecord{Message: "any"}, nil, "")
	if got := s.takePending("b"); len(got) != 1 || got[0].Message != "any" {
		t.Fatalf("b got %+v", got)
	}
	if got := s.takePending("a"); len(got) != 1 || got[0].Message != "setup on a" {
		t.Fatalf("a got %+v", got)
	}
	if got := s.takePending("a"); len(got) != 0 {
		t.Fatalf("taken twice: %+v", got)
	}
}

func TestDecodeErrorEnvelope(t *testing.T) {
	res := &http.Response{StatusCode: 418, Header: http.Header{}}
	if e := decodeErrorEnvelope(res, []byte(`{"error":{"code":"teapot","message":"short and stout"}}`)); e.Code != CodeInternalError || e.StatusCode != 418 {
		t.Fatalf("%+v", e)
	}
	res.StatusCode = 410
	if e := decodeErrorEnvelope(res, []byte(`{"error":{"code":"scope_closed","message":"closed","statusCode":410}}`)); e.Code != CodeScopeClosed {
		t.Fatalf("%+v", e)
	}
	res.StatusCode = 502
	if e := decodeErrorEnvelope(res, []byte(`<html>`)); e.Code != CodeInternalError {
		t.Fatalf("%+v", e)
	}
	res.StatusCode = 429
	res.Header.Set("retry-after", "2")
	e := decodeErrorEnvelope(res, []byte(`{"error":{"code":"rate_limited","message":"slow down","statusCode":429,"details":{"retryAfterMs":1500}}}`))
	if e.Code != CodeRateLimited || e.RetryAfter != 1500*time.Millisecond || !e.Retryable() {
		t.Fatalf("%+v", e)
	}
	e = decodeErrorEnvelope(res, []byte(`{"error":{"code":"rate_limited","message":"slow down"}}`))
	if e.RetryAfter != 2*time.Second {
		t.Fatalf("%+v", e)
	}
}

func TestClosedScopeRefusesHostCalls(t *testing.T) {
	m, _ := ParseManifest(testManifest)
	ctx, cancel := context.WithCancel(context.Background())
	s := &Scope{ID: "s", manifest: m, hostURL: "http://127.0.0.1:1", ctx: ctx, cancel: cancel, Deadline: time.Now().Add(time.Minute)}
	s.close()
	if _, err := s.AsCurrentUser().Request(context.Background(), "GET", "/", nil, nil); !IsCode(err, CodeScopeClosed) {
		t.Fatalf("err %v", err)
	}
	s2 := &Scope{ID: "s", manifest: m}
	if _, err := s2.CurrentUser(context.Background()); !IsCode(err, CodeForbidden) {
		t.Fatalf("module not in needs: %v", err)
	}
	s3 := &Scope{ID: "s", manifest: m, esMode: "direct", Deadline: time.Now().Add(time.Minute)}
	if _, err := s3.AsCurrentUser().Request(context.Background(), "GET", "/", nil, nil); !IsCode(err, CodeNotAvailable) {
		t.Fatalf("direct mode: %v", err)
	}
}

func TestResponseErrorMessage(t *testing.T) {
	cases := map[string]string{
		`{"error":{"type":"a","reason":"r","caused_by":{"type":"b","reason":"c"},"root_cause":[{"type":"d","reason":"e"}]}}`: "a\n\tCaused by:\n\t\tb: c\n\tRoot causes:\n\t\td: e",
		`{"found":false}`: `{"found":false}`,
		`"plain text"`:    "plain text",
		`""`:              "",
		`{"error":{"type":"a","caused_by":{"type":"b"}}}`: "a\n\tCaused by:\n\t\tb: undefined",
		``: "Response Error",
	}
	for body, want := range cases {
		if got := responseErrorMessage(json.RawMessage(body)); got != want {
			t.Errorf("%s: got %q", body, got)
		}
	}
}

func TestOrderedObject(t *testing.T) {
	obj, err := ParseOrderedObject([]byte(`{"z":1,"a":{"y":2,"b":3},"m":"<&>","z":4}`))
	if err != nil {
		t.Fatal(err)
	}
	out, _ := encodeJSON(obj.Without("m"))
	if string(out) != `{"z":4,"a":{"y":2,"b":3}}` {
		t.Fatalf("%s", out)
	}
	out, _ = encodeJSON(obj)
	if string(out) != `{"z":4,"a":{"y":2,"b":3},"m":"<&>"}` {
		t.Fatalf("%s", out)
	}
}

// G15: many concurrent callbacks from 2 Kibanas (run with -race).
func TestConcurrentCallbacksFromTwoKibanas(t *testing.T) {
	hostA, hostB := newFakeHost(t), newFakeHost(t)
	_, ts, _ := newTestServer(t, "")
	do(t, ts, "POST", "/v1/init", bearer, initBodyFor("kb-a", false, nil, okModules, false))
	do(t, ts, "POST", "/v1/init", bearer, initBodyFor("kb-b", true, nil, okModules, false))
	var wg sync.WaitGroup
	var failures atomic.Int32
	for i := 0; i < 64; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			host, instance := hostA, "kb-a"
			if i%2 == 1 {
				host, instance = hostB, "kb-b"
			}
			env := envelopeFor(host.URL, instance, time.Now().Add(time.Minute), "request")
			env["routeId"] = "es"
			env["request"] = map[string]any{"method": "get", "path": "/", "params": map[string]any{}, "query": map[string]any{}, "body": nil, "headers": map[string]any{}}
			if status, _ := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, env); status != 200 {
				failures.Add(1)
			}
		}(i)
	}
	wg.Wait()
	if failures.Load() != 0 {
		t.Fatalf("%d failures", failures.Load())
	}
	// Each Kibana got exactly its own host calls.
	if a, b := len(hostA.recorded("/v1/elasticsearch@1/request")), len(hostB.recorded("/v1/elasticsearch@1/request")); a != 32 || b != 32 {
		t.Fatalf("host A %d, host B %d", a, b)
	}
}

func taskBody(host, taskType, state string) map[string]any {
	env := envelope(host, time.Now().Add(time.Minute), "background")
	env["scope"].(map[string]any)["task"] = map[string]any{"id": "testPlugin:t1", "type": taskType, "hasCredentials": false}
	env["task"] = map[string]any{"id": "testPlugin:t1", "type": taskType, "params": map[string]any{}, "state": json.RawMessage(state), "attempts": 1}
	return env
}

func TestTaskRun(t *testing.T) {
	host, ts, _ := initialized(t, "")
	status, body := do(t, ts, "POST", "/v1/tasks@1/run", bearer, taskBody(host.URL, "testPlugin:count", `{"Count":41}`))
	if status != 200 || body != `{"state":{"Count":42}}` {
		t.Fatalf("%d %s", status, body)
	}
	status, body = do(t, ts, "POST", "/v1/tasks@1/run", bearer, taskBody(host.URL, "testPlugin:count", `{}`))
	if status != 200 || body != `{"state":{"Count":1}}` {
		t.Fatalf("empty state: %d %s", status, body)
	}
	if status, body := do(t, ts, "POST", "/v1/tasks@1/run", bearer, taskBody(host.URL, "other:type", `{}`)); status != 400 || !strings.Contains(body, "bad_request") {
		t.Fatalf("unknown type: %d %s", status, body)
	}
	req := taskBody(host.URL, "testPlugin:count", `{}`)
	req["scope"].(map[string]any)["kind"] = "request"
	if status, _ := do(t, ts, "POST", "/v1/tasks@1/run", bearer, req); status != 400 {
		t.Fatalf("request scope for a task: %d", status)
	}
}

func contractBody(host, method, kind string, args ...any) map[string]any {
	env := envelope(host, time.Now().Add(time.Minute), kind)
	env["method"] = method
	env["args"] = args
	return env
}

func TestContractInvoke(t *testing.T) {
	host, ts, _ := initialized(t, "")
	if status, body := do(t, ts, "POST", "/v1/contract@1/invoke", bearer, contractBody(host.URL, "sum", "background", 1, 2, 3)); status != 200 || body != `{"result":6}` {
		t.Fatalf("%d %s", status, body)
	}
	if status, body := do(t, ts, "POST", "/v1/contract@1/invoke", bearer, contractBody(host.URL, "sum", "background", "x")); status != 500 || !strings.Contains(body, `"code":"internal_error"`) || !strings.Contains(body, `"details":{"code":"not_a_number","status":400}`) {
		t.Fatalf("contract error: %d %s", status, body)
	}
	if status, body := do(t, ts, "POST", "/v1/contract@1/invoke", bearer, contractBody(host.URL, "whoami", "request")); status != 200 || body != `{"result":"elastic"}` {
		t.Fatalf("request scope: %d %s", status, body)
	}
	if status, _ := do(t, ts, "POST", "/v1/contract@1/invoke", bearer, contractBody(host.URL, "whoami", "background")); status != 400 {
		t.Fatalf("wrong scope kind: %d", status)
	}
	if status, _ := do(t, ts, "POST", "/v1/contract@1/invoke", bearer, contractBody(host.URL, "nope", "background")); status != 400 {
		t.Fatalf("unknown method: %d", status)
	}
}

// Module clients against the fake host: request bodies and outcome mapping.
func TestModuleClients(t *testing.T) {
	host := newFakeHost(t)
	m, _ := ParseManifest(testManifest)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s := &Scope{ID: "s", manifest: m, hostURL: host.URL, token: testToken, secret: testSecret, ctx: ctx, cancel: cancel, Deadline: time.Now().Add(time.Minute), esMode: "proxy"}

	host.handle("/v1/savedObjects.client@1/get", func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"error":{"code":"notFound","statusCode":404,"error":"Not Found","message":"Saved object [a/b] not found"}}`)
	})
	_, err := s.SavedObjects().Get(context.Background(), "a", "b")
	var soErr *SavedObjectsError
	if !errors.As(err, &soErr) || soErr.Code != "notFound" || !IsSavedObjectsCode(err, "notFound") {
		t.Fatalf("get: %v", err)
	}
	host.handle("/v1/savedObjects.client@1/create", func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"result":{"id":"1","type":"a","attributes":{"x":1},"references":[],"version":"WzEsMV0="}}`)
	})
	obj, err := s.InternalSavedObjects().Create(context.Background(), SavedObjectsCreate{Type: "a", Attributes: map[string]int{"x": 1}, Refresh: "wait_for"})
	if err != nil || obj.ID != "1" || obj.Version == "" {
		t.Fatalf("create: %+v %v", obj, err)
	}
	if body := string(host.recorded("/v1/savedObjects.client@1/create")[0].body); body != `{"as":"internalUser","type":"a","attributes":{"x":1},"refresh":"wait_for"}` {
		t.Fatalf("create body %s", body)
	}
	host.handle("/v1/savedObjects.client@1/find", func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"result":{"saved_objects":[{"id":"1","type":"a","attributes":{},"references":[],"score":1}],"total":1,"page":1,"per_page":20}}`)
	})
	found, err := s.SavedObjects().Find(context.Background(), SavedObjectsFind{Type: "a", Filter: "a.attributes.x: 1"})
	if err != nil || found.Total != 1 || len(found.SavedObjects) != 1 {
		t.Fatalf("find: %+v %v", found, err)
	}
	host.handle("/v1/tasks@1/ensureScheduled", func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"task":{"id":"testPlugin:sweep","type":"testPlugin:count","schedule":{"interval":"1m"}}}`)
	})
	task, err := s.Tasks().EnsureScheduled(context.Background(), TasksEnsureScheduledRequest{ID: "sweep", Type: "testPlugin:count", Schedule: &TaskSchedule{Interval: "1m"}})
	if err != nil || task.ID != "testPlugin:sweep" {
		t.Fatalf("ensureScheduled: %+v %v", task, err)
	}
	host.handle("/v1/featureFlags@1/getValue", func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"key":"testPlugin.on","value":true}`)
	})
	if on, err := s.BoolFlag(context.Background(), "testPlugin.on"); err != nil || !on {
		t.Fatalf("flag: %v %v", on, err)
	}
	host.handle("/v1/telemetry@1/reportEvent", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(429)
		w.Header().Set("retry-after", "1")
		_, _ = io.WriteString(w, `{"error":{"code":"rate_limited","message":"over quota","statusCode":429,"details":{"retryAfterMs":250}}}`)
	})
	err = s.ReportEvent(context.Background(), "test_event", map[string]int{"n": 1})
	var sdkErr *Error
	if !errors.As(err, &sdkErr) || sdkErr.Code != CodeRateLimited || sdkErr.RetryAfter != 250*time.Millisecond {
		t.Fatalf("rate limited: %v", err)
	}
	// A module the manifest does not need never reaches the host.
	before := len(host.recorded(""))
	if _, err := s.GetLicense(context.Background()); !IsCode(err, CodeForbidden) || len(host.recorded("")) != before {
		t.Fatalf("licensing: %v", err)
	}
}

// Hostile host: answers that are not what the spec says become internal_error, never a hang or a
// panic, and never `unavailable` towards Kibana.
func TestHostileHost(t *testing.T) {
	host, ts, _ := initialized(t, "")
	cases := map[string]http.HandlerFunc{
		"not json": func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, `<html>`) },
		"unknown code": func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(503)
			_, _ = io.WriteString(w, `{"error":{"code":"meltdown","message":"x"}}`)
		},
		"unavailable": func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(503)
			_, _ = io.WriteString(w, `{"error":{"code":"unavailable","message":"x"}}`)
		},
		"truncated": func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, `{"statusCode":200,"hea`) },
		"empty 200": func(w http.ResponseWriter, r *http.Request) {},
		"hijack and die": func(w http.ResponseWriter, r *http.Request) {
			c, _, _ := http.NewResponseController(w).Hijack()
			_ = c.Close()
		},
	}
	for name, fn := range cases {
		host.handle("/v1/elasticsearch@1/request", fn)
		status, body := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "es", time.Now().Add(5*time.Second)))
		if status != 500 || !strings.Contains(body, `"code":"internal_error"`) {
			t.Errorf("%s: %d %s", name, status, body)
		}
	}
}

// Hostile client (holds the secret): malformed envelopes are refused without running plugin code.
func TestHostileClient(t *testing.T) {
	host, ts, _ := initialized(t, "")
	missing := invokeBody(host.URL, "echo", time.Now().Add(time.Minute))
	delete(missing["scope"].(map[string]any), "token")
	cases := map[string]any{
		"not json":       `{"routeId":`,
		"array":          `[]`,
		"missing token":  missing,
		"no host":        map[string]any{"routeId": "echo", "scope": map[string]any{"id": "x", "token": testToken, "kind": "request", "deadline": time.Now().Add(time.Minute).UnixMilli()}},
		"wrong types":    `{"routeId":1,"host":"x","scope":[]}`,
		"duplicate keys": `{"routeId":"echo","routeId":"boom"}`,
	}
	for name, body := range cases {
		if status, out := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, body); status != 400 && status != 404 {
			t.Errorf("%s: %d %s", name, status, out)
		}
	}
	if status, _ := do(t, ts, "GET", "/v1/http.routes@1/invoke", bearer, nil); status != 404 {
		t.Errorf("wrong method: %d", status)
	}
}

// G15: Serve prints the readiness line, then drains an in-flight callback on shutdown.
func TestServeReadinessAndDrain(t *testing.T) {
	plugin := testPlugin(t)
	entered := make(chan struct{})
	plugin.Routes["slow"] = func(ctx context.Context, req *Request, scope *Scope) (*Response, error) {
		close(entered)
		time.Sleep(300 * time.Millisecond)
		return OK("done"), nil
	}
	stdout := &syncBuffer{}
	srv, err := NewServer(plugin, testSecret, Options{Stdout: stdout})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	served := make(chan error, 1)
	go func() { served <- Serve(ctx, srv, "127.0.0.1:0") }()
	var ready ReadyLine
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		line, _, _ := strings.Cut(stdout.String(), "\n")
		if json.Unmarshal([]byte(line), &ready) == nil && ready.Port != 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if ready.Type != "ready" || ready.PluginID != "testPlugin" || ready.Protocol != 1 || ready.Port == 0 {
		t.Fatalf("readiness line %q", stdout.String())
	}
	base := &httptest.Server{URL: fmt.Sprintf("http://127.0.0.1:%d", ready.Port)}
	do(t, base, "POST", "/v1/init", bearer, initBody(nil, okModules))
	host := newFakeHost(t)
	result := make(chan string, 1)
	go func() {
		status, body := do(t, base, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "slow", time.Now().Add(time.Minute)))
		result <- fmt.Sprint(status, " ", body)
	}()
	<-entered
	cancel() // like SIGTERM
	if got := <-result; got != `200 {"response":{"statusCode":200,"body":"done"}}` {
		t.Fatalf("in-flight callback: %s", got)
	}
	if err := <-served; err != nil {
		t.Fatalf("serve: %v", err)
	}
}
