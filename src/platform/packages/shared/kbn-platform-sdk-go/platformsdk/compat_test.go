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
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// Tests for the forward compatibility and versioning rules of the contract (README "Versioning").

// Requests Kibana sends are lenient: unknown fields anywhere in an envelope are ignored.
func TestUnknownFieldsInRequestsAreIgnored(t *testing.T) {
	host := newFakeHost(t)
	_, ts, _ := newTestServer(t, "")
	init := initBody(map[string]any{}, okModules)
	init["futureTopLevel"] = map[string]any{"a": 1}
	init["host"].(map[string]any)["futureHostField"] = true
	init["host"].(map[string]any)["info"].(map[string]any)["futureInfoField"] = "x"
	if status, body := do(t, ts, "POST", "/v1/init", bearer, init); status != 200 {
		t.Fatalf("init: %d %s", status, body)
	}

	future := func(env map[string]any) map[string]any {
		env["futureEnvelopeField"] = []int{1}
		env["host"].(map[string]any)["futureHost"] = "x"
		env["scope"].(map[string]any)["futureScope"] = map[string]any{"nested": true}
		env["scope"].(map[string]any)["principal"].(map[string]any)["futurePrincipal"] = 1
		return env
	}
	invoke := future(invokeBody(host.URL, "echo", time.Now().Add(time.Minute)))
	invoke["request"].(map[string]any)["futureRequestField"] = "x"
	if status, body := do(t, ts, "POST", "/v1/http.routes@1/invoke", bearer, invoke); status != 200 {
		t.Fatalf("invoke: %d %s", status, body)
	}
	run := future(taskBody(host.URL, "testPlugin:count", `{"Count":1}`))
	run["task"].(map[string]any)["futureTaskField"] = "x"
	run["scope"].(map[string]any)["task"].(map[string]any)["futureScopeTask"] = 1
	if status, body := do(t, ts, "POST", "/v1/tasks@1/run", bearer, run); status != 200 || body != `{"state":{"Count":2}}` {
		t.Fatalf("run: %d %s", status, body)
	}
	if status, body := do(t, ts, "POST", "/v1/contract@1/invoke", bearer, future(contractBody(host.URL, "sum", "background", 1))); status != 200 {
		t.Fatalf("contract: %d %s", status, body)
	}
	if status, body := do(t, ts, "POST", "/v1/start", bearer, future(envelope(host.URL, time.Now().Add(time.Minute), "background"))); status != 200 {
		t.Fatalf("start: %d %s", status, body)
	}
}

// Responses Kibana returns to host calls are lenient too.
func TestUnknownFieldsInHostResponsesAreIgnored(t *testing.T) {
	host := newFakeHost(t)
	host.handle("/v1/tasks@1/runSoon", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"id":"testPlugin:t1","futureField":{"x":1}}`))
	})
	m, _ := ParseManifest(testManifest)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s := &Scope{ID: "s", manifest: m, hostURL: host.URL, token: testToken, secret: testSecret, ctx: ctx, cancel: cancel, Deadline: time.Now().Add(time.Minute), esMode: "proxy"}
	if id, err := s.Tasks().RunSoon(context.Background(), "t1"); err != nil || id != "testPlugin:t1" {
		t.Fatalf("runSoon: %q %v", id, err)
	}
}

// A module client refuses an operation of a major the plugin did not negotiate, without a host call
// (the host would answer 403).
func TestOtherMajorRefusedBeforeSending(t *testing.T) {
	host := newFakeHost(t)
	m, err := ParseManifest([]byte(`{"id":"testPlugin","version":"1.0.0","protocol":1,"needs":{"tasks":"2.0"},"contributes":{}}`))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s := &Scope{ID: "s", manifest: m, hostURL: host.URL, token: testToken, secret: testSecret, ctx: ctx, cancel: cancel, Deadline: time.Now().Add(time.Minute), esMode: "proxy"}
	_, err = s.Tasks().RunSoon(context.Background(), "t1")
	if !IsCode(err, CodeForbidden) || !strings.Contains(err.Error(), "major 1") {
		t.Fatalf("got %v", err)
	}
	if calls := host.recorded("/v1/tasks@1/runSoon"); len(calls) != 0 {
		t.Fatalf("host was called %d times", len(calls))
	}
}

var versionedManifest = []byte(`{
  "id": "testPlugin", "version": "2.0.0", "protocol": 1,
  "needs": {"tasks": "1.0"},
  "x-release": {"commit": "abc"},
  "contributes": {
    "x-ui-hints": {"icon": "clock"},
    "tasks": [{"type": "testPlugin:sync", "title": "Sync", "stateSchemaVersion": 2}]
  }
}`)

// versionedServer runs a plugin whose task type declares stateSchemaVersion 2; the runner is given.
func versionedServer(t *testing.T, runner TaskRunner) (*fakeHost, *httptest.Server) {
	t.Helper()
	m, err := ParseManifest(versionedManifest)
	if err != nil {
		t.Fatal(err)
	}
	host := newFakeHost(t)
	_, ts, _ := newTestServerWith(t, &Plugin{Manifest: m, Tasks: map[string]TaskRunner{"testPlugin:sync": runner}}, "")
	if status, body := do(t, ts, "POST", "/v1/init", bearer, initBody(map[string]any{}, map[string]string{"tasks": "1.0"})); status != 200 {
		t.Fatalf("init %d %s", status, body)
	}
	return host, ts
}

func versionedRun(host string, stored int, state string) map[string]any {
	body := taskBody(host, "testPlugin:sync", state)
	if stored != 0 {
		body["task"].(map[string]any)["stateSchemaVersion"] = stored
	}
	return body
}

// tasks_v1_run with stateSchemaVersion: the stored version reaches the runner, and the declared one
// goes back.
func TestTaskStateSchemaVersion(t *testing.T) {
	var seen []int
	host, ts := versionedServer(t, func(ctx context.Context, run *TaskRun, scope *Scope) (*TaskResult, error) {
		seen = append(seen, run.StateSchemaVersion())
		var state struct {
			Total   int `json:"total"`
			Archive struct {
				Total int `json:"total"`
			} `json:"archive"`
		}
		if err := run.DecodeState(&state); err != nil {
			return nil, err
		}
		if run.StateSchemaVersion() < 2 { // version 1 (or unversioned) kept the total at the top
			state.Archive.Total = state.Total
		}
		return &TaskResult{State: map[string]any{"archive": map[string]any{"total": state.Archive.Total + 1}}}, nil
	})
	for _, c := range []struct {
		stored int
		state  string
	}{{0, `{"total":4}`}, {1, `{"total":4}`}, {2, `{"archive":{"total":4}}`}} {
		status, body := do(t, ts, "POST", "/v1/tasks@1/run", bearer, versionedRun(host.URL, c.stored, c.state))
		if status != 200 || body != `{"state":{"archive":{"total":5}},"stateSchemaVersion":2}` {
			t.Fatalf("stored %d: %d %s", c.stored, status, body)
		}
	}
	if len(seen) != 3 || seen[0] != 0 || seen[1] != 1 || seen[2] != 2 {
		t.Fatalf("runner saw versions %v", seen)
	}
}

// Kibana tags whatever state it stores with the declared version, so the runtime refuses a run that
// would keep older state unmigrated, or answer with another version.
func TestTaskStateSchemaVersionMistakes(t *testing.T) {
	var result *TaskResult
	host, ts := versionedServer(t, func(ctx context.Context, run *TaskRun, scope *Scope) (*TaskResult, error) {
		return result, nil
	})
	result = nil // keep the state
	if status, body := do(t, ts, "POST", "/v1/tasks@1/run", bearer, versionedRun(host.URL, 2, `{"a":1}`)); status != 200 || body != `{"stateSchemaVersion":2}` {
		t.Fatalf("keep state at the declared version: %d %s", status, body)
	}
	if status, body := do(t, ts, "POST", "/v1/tasks@1/run", bearer, versionedRun(host.URL, 1, `{"a":1}`)); status != 500 || !strings.Contains(body, "internal_error") {
		t.Fatalf("keep state of an older version: %d %s", status, body)
	}
	result = &TaskResult{State: map[string]any{}, StateSchemaVersion: 3}
	if status, body := do(t, ts, "POST", "/v1/tasks@1/run", bearer, versionedRun(host.URL, 2, `{}`)); status != 500 || !strings.Contains(body, "internal_error") {
		t.Fatalf("another version: %d %s", status, body)
	}
}

// Contract method errors: 500 internal_error with the method's status, code and saved object.
func TestContractSavedObjectsError(t *testing.T) {
	m, _ := ParseManifest([]byte(`{"id":"testPlugin","version":"1.0.0","protocol":1,"needs":{"contract":"1.0"},
	  "contributes":{"contractMethods":[{"name":"get","scope":"background"}]}}`))
	host := newFakeHost(t)
	_, ts, _ := newTestServerWith(t, &Plugin{Manifest: m, ContractMethods: map[string]ContractHandler{
		"get": func(ctx context.Context, args []json.RawMessage, scope *Scope) (any, error) {
			return nil, &SavedObjectsError{Code: "notFound", StatusCode: 404, Reason: "Not Found", Message: "Saved object [a/b] not found"}
		},
	}}, "")
	do(t, ts, "POST", "/v1/init", bearer, initBody(map[string]any{}, map[string]string{"contract": "1.0"}))
	status, body := do(t, ts, "POST", "/v1/contract@1/invoke", bearer, contractBody(host.URL, "get", "background"))
	var out errorEnvelope
	if err := json.Unmarshal([]byte(body), &out); err != nil || status != 500 || out.Error.Code != CodeInternalError {
		t.Fatalf("%d %s", status, body)
	}
	if out.Error.Details["status"] != float64(404) || out.Error.Details["code"] != "notFound" || out.Error.Message != "Saved object [a/b] not found" {
		t.Fatalf("details %+v", out.Error)
	}
}

// The manifest identity matches the host's canonicalJson: keys sorted by UTF-16 code units at
// every level, no whitespace, JSON.stringify escaping and number formatting. Expected strings come
// from canonicalJson in @kbn/platform-sdk.
func TestCanonicalManifestJSON(t *testing.T) {
	cases := map[string]string{
		`{"b":1,"a":{"d":[3,{"z":1,"y":2}],"c":null}}`:                 `{"a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}`,
		"{\"\uff61\":1,\"\U0001F600\":2,\"a\":3}":                      "{\"a\":3,\"\U0001F600\":2,\"\uff61\":1}",
		`{"s":"<&>\u2028\u0001\"\\/é","n":[1.0,1e21,1e-7,0.1,-0,100]}`: "{\"n\":[1,1e+21,1e-7,0.1,0,100],\"s\":\"<&>\u2028\\u0001\\\"\\\\/é\"}",
	}
	for in, want := range cases {
		got, err := canonicalManifestJSON([]byte(in))
		if err != nil || string(got) != want {
			t.Errorf("%s:\n got %s (%v)\nwant %s", in, got, err, want)
		}
	}
	// sha256 of `{"a":1}`.
	if h, _ := ManifestHash([]byte(`{ "a": 1 }`)); h != "sha256:015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862" {
		t.Fatalf("hash %s", h)
	}
}

// Valid manifests with x- fields and stateSchemaVersion parse, and the runtime reads the version.
func TestExtensionFieldsAndStateSchemaVersion(t *testing.T) {
	m, err := ParseManifest(versionedManifest)
	if err != nil {
		t.Fatal(err)
	}
	if m.TaskStateSchemaVersion("testPlugin:sync") != 2 || m.TaskStateSchemaVersion("other") != 0 {
		t.Fatal("stateSchemaVersion not read")
	}
	if !strings.Contains(string(m.Raw), `"x-release"`) {
		t.Fatal("x- fields must be served: they are part of the hash")
	}
	if _, err := ParseManifest([]byte(`{"id":"a","version":"1.0.0","protocol":2,"needs":{},"contributes":{}}`)); err == nil {
		t.Fatal("protocol 2 must be refused by a protocol 1 runtime")
	}
}
