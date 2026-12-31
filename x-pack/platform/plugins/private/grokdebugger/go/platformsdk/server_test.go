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
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

const testSecret = "0123456789abcdef0123456789abcdef0123456789a"
const testToken = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

var testManifest = []byte(`{
  "id": "testPlugin", "version": "1.2.3", "protocol": 1,
  "needs": {"http.routes": "1.0", "elasticsearch": "1.1"},
  "events": [],
  "contributes": {"routes": [
    {"id": "echo", "method": "post", "path": "/api/testPlugin/echo", "security": {"authz": {"enabled": false, "reason": "test"}}},
    {"id": "es", "method": "get", "path": "/api/testPlugin/es", "security": {"authz": {"enabled": false, "reason": "test"}}},
    {"id": "slow", "method": "get", "path": "/api/testPlugin/slow", "security": {"authz": {"enabled": false, "reason": "test"}}},
    {"id": "boom", "method": "get", "path": "/api/testPlugin/boom", "security": {"authz": {"enabled": false, "reason": "test"}}}
  ]}
}`)

// fakeHost records host calls and answers them like platformSdkHost.
type fakeHost struct {
	*httptest.Server
	mu    sync.Mutex
	calls []hostCall
}

type hostCall struct {
	path, auth, scope string
	body              json.RawMessage
}

func newFakeHost(t *testing.T) *fakeHost {
	h := &fakeHost{}
	h.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		h.mu.Lock()
		h.calls = append(h.calls, hostCall{r.URL.Path, r.Header.Get("authorization"), r.Header.Get("kbn-sdk-scope"), body})
		h.mu.Unlock()
		w.Header().Set("content-type", "application/json")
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

func (h *fakeHost) recorded() []hostCall {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]hostCall(nil), h.calls...)
}

func newTestServer(t *testing.T, shipLogs bool) (*Server, *httptest.Server, *bytes.Buffer) {
	t.Helper()
	m, err := ParseManifest(testManifest)
	if err != nil {
		t.Fatal(err)
	}
	setups := 0
	plugin := &Plugin{
		Manifest: m,
		Setup: func(SetupContext) error {
			setups++
			if setups > 1 {
				return errors.New("setup ran twice")
			}
			return nil
		},
		Routes: map[string]RouteHandler{
			"echo": func(ctx context.Context, req *Request, scope *Scope) (*Response, error) {
				scope.Log.Info("echo")
				return &Response{StatusCode: 201, Body: map[string]any{"got": req.Body, "user": scope.Principal.Username}}, nil
			},
			"es": func(ctx context.Context, req *Request, scope *Scope) (*Response, error) {
				res, err := scope.AsCurrentUser().Request(ctx, "GET", "/x/_search", map[string]any{"size": 1}, nil)
				if err != nil {
					return nil, err
				}
				esErr := res.Err()
				return &Response{StatusCode: esErr.StatusCode, Body: map[string]string{"message": esErr.Error()}}, nil
			},
			"slow": func(ctx context.Context, req *Request, scope *Scope) (*Response, error) {
				<-ctx.Done()
				return nil, ctx.Err()
			},
			"boom": func(ctx context.Context, req *Request, scope *Scope) (*Response, error) {
				panic("boom")
			},
		},
	}
	var stdout bytes.Buffer
	srv, err := NewServer(plugin, testSecret, &syncWriter{w: &stdout}, shipLogs)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv)
	t.Cleanup(ts.Close)
	return srv, ts, &stdout
}

type syncWriter struct {
	mu sync.Mutex
	w  io.Writer
}

func (s *syncWriter) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.w.Write(p)
}

func do(t *testing.T, ts *httptest.Server, method, path, auth string, body any) (int, string) {
	t.Helper()
	var r io.Reader
	if body != nil {
		payload, _ := encodeJSON(body) // like JSON.stringify: no HTML escaping
		r = bytes.NewReader(payload)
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

func initBody(config any, modules map[string]string) map[string]any {
	return map[string]any{
		"pluginId": "testPlugin", "protocol": 1, "modules": modules, "config": config, "logLevel": "info",
		"host": map[string]any{"protocol": []int{1}, "modules": map[string]any{}, "info": map[string]any{
			"kibanaVersion": "9.7.0", "buildFlavor": "traditional", "dev": false, "instanceId": "kb-1",
		}},
	}
}

var okModules = map[string]string{"http.routes": "1.0", "elasticsearch": "1.3"}

func envelope(host string, deadline time.Time, kind string) map[string]any {
	return map[string]any{
		"host": map[string]any{"url": host, "protocol": 1},
		"scope": map[string]any{
			"id": "s1", "token": testToken, "kind": kind, "deadline": deadline.UnixMilli(),
			"principal": map[string]any{"username": "elastic"}, "locale": "en",
			"elasticsearch": map[string]any{"mode": "proxy"},
		},
	}
}

func invokeBody(host, route string, deadline time.Time) map[string]any {
	env := envelope(host, deadline, "request")
	env["routeId"] = route
	env["request"] = map[string]any{"method": "post", "path": "/x", "params": map[string]any{}, "query": map[string]any{}, "body": map[string]any{"a": "<b>"}, "headers": map[string]any{}}
	return env
}

const bearer = "Bearer " + testSecret

func TestHealthAndAuth(t *testing.T) {
	_, ts, _ := newTestServer(t, false)
	status, body := do(t, ts, "GET", "/v1/health", "", nil)
	if status != 200 || body != `{"status":"ok","pluginId":"testPlugin","version":"1.2.3","protocol":1,"initialized":false}` {
		t.Fatalf("%d %s", status, body)
	}
	unauthorized := `{"error":{"code":"unauthorized","message":"unauthorized","statusCode":401}}`
	for _, auth := range []string{"", "Bearer nope", "Basic " + testSecret, testSecret, "Bearer " + testSecret + "x"} {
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
	_, ts, _ := newTestServer(t, false)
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

func TestInit(t *testing.T) {
	srv, ts, _ := newTestServer(t, false)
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
	_, ts, _ := newTestServer(t, false)
	cases := []map[string]string{
		{"http.routes": "1.0", "elasticsearch": "1.0"}, // minor lower than needed
		{"http.routes": "1.0", "elasticsearch": "2.1"}, // other major
		{"http.routes": "1.0"},                         // missing
	}
	for _, modules := range cases {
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

func TestCallbacksBeforeInitAreUnavailable(t *testing.T) {
	host := newFakeHost(t)
	_, ts, _ := newTestServer(t, false)
	status, body := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "echo", time.Now().Add(time.Minute)))
	if status != 503 || !strings.Contains(body, `"code":"unavailable"`) {
		t.Fatalf("%d %s", status, body)
	}
	status, _ = do(t, ts, "POST", "/v1/start", bearer, envelope(host.URL, time.Now().Add(time.Minute), "background"))
	if status != 503 {
		t.Fatalf("start before init: %d", status)
	}
}

func initialized(t *testing.T, shipLogs bool) (*fakeHost, *httptest.Server, *bytes.Buffer) {
	host := newFakeHost(t)
	_, ts, stdout := newTestServer(t, shipLogs)
	if status, body := do(t, ts, "POST", "/v1/init", bearer, initBody(map[string]any{}, okModules)); status != 200 {
		t.Fatalf("init %d %s", status, body)
	}
	return host, ts, stdout
}

func TestInvoke(t *testing.T) {
	host, ts, _ := initialized(t, false)
	status, body := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "echo", time.Now().Add(time.Minute)))
	if status != 200 || body != `{"response":{"statusCode":201,"body":{"got":{"a":"<b>"},"user":"elastic"}}}` {
		t.Fatalf("%d %s", status, body)
	}
	status, body = do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "nope", time.Now().Add(time.Minute)))
	if status != 404 || !strings.Contains(body, `"code":"not_found"`) {
		t.Fatalf("unknown route: %d %s", status, body)
	}
	wrongKind := invokeBody(host.URL, "echo", time.Now().Add(time.Minute))
	wrongKind["scope"].(map[string]any)["kind"] = "background"
	if status, _ := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, wrongKind); status != 400 {
		t.Fatalf("background scope for invoke: %d", status)
	}
}

func TestInvokeCallsHostWithSecretAndScope(t *testing.T) {
	host, ts, _ := initialized(t, false)
	status, body := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "es", time.Now().Add(time.Minute)))
	if status != 200 || body != `{"response":{"statusCode":404,"body":{"message":"index_not_found_exception"}}}` {
		t.Fatalf("%d %s", status, body)
	}
	calls := host.recorded()
	if len(calls) != 1 {
		t.Fatalf("calls %+v", calls)
	}
	c := calls[0]
	if c.path != "/v1/elasticsearch@1/request" || c.auth != bearer || c.scope != testToken {
		t.Fatalf("call %+v", c)
	}
	if string(c.body) != `{"as":"currentUser","method":"GET","path":"/x/_search","querystring":{"size":1}}` {
		t.Fatalf("body %s", c.body)
	}
}

func TestDeadline(t *testing.T) {
	host, ts, _ := initialized(t, false)
	status, body := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "echo", time.Now().Add(-time.Second)))
	if status != 504 || !strings.Contains(body, `"code":"timeout"`) {
		t.Fatalf("passed deadline: %d %s", status, body)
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

func TestAbortWhenKibanaCloses(t *testing.T) {
	m, _ := ParseManifest(testManifest)
	aborted := make(chan error, 1)
	plugin := &Plugin{Manifest: m, Routes: map[string]RouteHandler{
		"echo": nil, "es": nil, "boom": nil,
		"slow": func(ctx context.Context, req *Request, scope *Scope) (*Response, error) {
			<-ctx.Done()
			aborted <- ctx.Err()
			return nil, ctx.Err()
		},
	}}
	srv, err := NewServer(plugin, testSecret, io.Discard, false)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv)
	defer ts.Close()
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

func TestHandlerPanicIsInternalError(t *testing.T) {
	host, ts, _ := initialized(t, false)
	status, body := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "boom", time.Now().Add(time.Minute)))
	if status != 500 || !strings.Contains(body, `"code":"internal_error"`) || strings.Contains(body, "stack") {
		t.Fatalf("%d %s", status, body)
	}
}

func TestEvents(t *testing.T) {
	host, ts, _ := initialized(t, false)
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
	_, ts, _ := newTestServer(t, false)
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

func TestLogsShipToHostInScope(t *testing.T) {
	host, ts, stdout := initialized(t, true)
	if status, _ := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invokeBody(host.URL, "echo", time.Now().Add(time.Minute))); status != 200 {
		t.Fatal("invoke")
	}
	var shipped []hostCall
	for _, c := range host.recorded() {
		if c.path == "/v1/logging@1/write" {
			shipped = append(shipped, c)
		}
	}
	if len(shipped) != 1 || shipped[0].scope != testToken {
		t.Fatalf("shipped %+v", shipped)
	}
	var in struct{ Records []LogRecord }
	_ = json.Unmarshal(shipped[0].body, &in)
	// The init record (queued while no scope was open) and the handler's record.
	if len(in.Records) != 2 || in.Records[1].Message != "echo" || in.Records[1].ScopeID != "s1" {
		t.Fatalf("records %+v", in.Records)
	}
	if !strings.Contains(stdout.String(), `{"type":"log","@timestamp":`) || strings.Contains(stdout.String(), testToken) {
		t.Fatalf("stdout %s", stdout.String())
	}
}

func TestDecodeErrorEnvelope(t *testing.T) {
	e := decodeErrorEnvelope(418, []byte(`{"error":{"code":"teapot","message":"short and stout"}}`))
	if e.Code != CodeInternalError || e.StatusCode != 418 {
		t.Fatalf("%+v", e)
	}
	e = decodeErrorEnvelope(410, []byte(`{"error":{"code":"scope_closed","message":"closed","statusCode":410}}`))
	if e.Code != CodeScopeClosed {
		t.Fatalf("%+v", e)
	}
	e = decodeErrorEnvelope(502, []byte(`<html>`))
	if e.Code != CodeInternalError {
		t.Fatalf("%+v", e)
	}
}

func TestClosedScopeRefusesHostCalls(t *testing.T) {
	s := &Scope{ID: "s", needs: map[string]string{"elasticsearch": "1.0"}, hostURL: "http://127.0.0.1:1"}
	s.close()
	_, err := s.AsCurrentUser().Request(context.Background(), "GET", "/", nil, nil)
	if !IsCode(err, CodeScopeClosed) {
		t.Fatalf("err %v", err)
	}
	s2 := &Scope{ID: "s", needs: map[string]string{}}
	if _, err := s2.CurrentUser(context.Background()); !IsCode(err, CodeForbidden) {
		t.Fatalf("module not in needs: %v", err)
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
