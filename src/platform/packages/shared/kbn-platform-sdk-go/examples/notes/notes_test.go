/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/elastic/kibana/src/platform/packages/shared/kbn-platform-sdk-go/platformsdk"
)

const secret = "0123456789abcdef0123456789abcdef"

// fakeHost answers host operations from a table of canned bodies and records every call.
type fakeHost struct {
	*httptest.Server
	mu      sync.Mutex
	calls   map[string][]map[string]any
	answers map[string]func(body map[string]any) (int, string)
}

func newFakeHost(t *testing.T) *fakeHost {
	h := &fakeHost{calls: map[string][]map[string]any{}, answers: map[string]func(map[string]any) (int, string){}}
	h.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &body)
		h.mu.Lock()
		h.calls[r.URL.Path] = append(h.calls[r.URL.Path], body)
		answer := h.answers[r.URL.Path]
		h.mu.Unlock()
		status, out := 200, `{"ok":true}`
		if answer != nil {
			status, out = answer(body)
		}
		w.Header().Set("content-type", "application/json")
		if status == 429 {
			w.Header().Set("retry-after", "2")
		}
		w.WriteHeader(status)
		_, _ = io.WriteString(w, out)
	}))
	t.Cleanup(h.Close)
	return h
}

func (h *fakeHost) on(path string, fn func(body map[string]any) (int, string)) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.answers[path] = fn
}

func (h *fakeHost) callsTo(path string) []map[string]any {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.calls[path]
}

type harness struct {
	t    *testing.T
	host *fakeHost
	ts   *httptest.Server
	seq  int
}

func newHarness(t *testing.T, config string) *harness {
	t.Helper()
	manifest, err := platformsdk.ParseManifest(manifestJSON)
	if err != nil {
		t.Fatal(err)
	}
	srv, err := platformsdk.NewServer(newPlugin(manifest), secret, platformsdk.Options{Stdout: io.Discard, LogTransport: "host"})
	if err != nil {
		t.Fatal(err)
	}
	h := &harness{t: t, host: newFakeHost(t), ts: httptest.NewServer(srv)}
	t.Cleanup(h.ts.Close)
	modules := map[string]any{}
	served := map[string]any{}
	for name, v := range manifest.Needs {
		modules[name] = v
		served[name] = []string{v}
	}
	status, body := h.post("/v1/init", map[string]any{
		"pluginId": "goNotes", "protocol": 1, "modules": modules, "config": json.RawMessage(config),
		"host":     map[string]any{"protocol": []int{1}, "modules": served, "info": map[string]any{"kibanaVersion": "9.7.0", "buildFlavor": "traditional", "dev": false, "instanceId": "kb-1"}},
		"logLevel": "info", "stdoutCaptured": false,
	})
	if status != 200 {
		t.Fatalf("init: %d %s", status, body)
	}
	return h
}

func (h *harness) post(path string, body any) (int, string) {
	h.t.Helper()
	payload, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", h.ts.URL+path, bytes.NewReader(payload))
	req.Header.Set("authorization", "Bearer "+secret)
	req.Header.Set("content-type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer res.Body.Close()
	out, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(out)
}

func (h *harness) envelope(kind string, task map[string]any) map[string]any {
	h.seq++
	scope := map[string]any{
		"id": "scp_" + string(rune('a'+h.seq)), "token": "tok", "kind": kind,
		"deadline": time.Now().Add(time.Minute).UnixMilli(), "principal": nil, "locale": "en",
		"elasticsearch": map[string]any{"mode": "proxy"},
	}
	if kind == "request" {
		scope["principal"] = map[string]any{"username": "u"}
		scope["space"] = "default"
	}
	if task != nil {
		scope["task"] = map[string]any{"id": task["id"], "type": task["type"], "hasCredentials": false}
	}
	return map[string]any{"host": map[string]any{"url": h.host.URL, "protocol": 1, "instanceId": "kb-1"}, "scope": scope}
}

// invoke calls a route and returns the plugin's response.
func (h *harness) invoke(routeID string, params map[string]string, query map[string]any, body any) platformsdk.Response {
	h.t.Helper()
	req := h.envelope("request", nil)
	req["routeId"] = routeID
	req["request"] = map[string]any{"method": "get", "path": "/api/goNotes", "params": params, "query": query, "body": body, "headers": map[string]any{}}
	status, out := h.post("/v1/http.routes@1/invoke", req)
	if status != 200 {
		h.t.Fatalf("invoke %s: %d %s", routeID, status, out)
	}
	var res struct{ Response platformsdk.Response }
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		h.t.Fatal(err)
	}
	return res.Response
}

func bodyOf(t *testing.T, res platformsdk.Response) map[string]any {
	t.Helper()
	raw, _ := json.Marshal(res.Body)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	return out
}

const soObject = `{"id":"n1","type":"go-notes-note","attributes":{"title":"t","body":"b","pinned":false,"archived":false},"references":[],"version":"WzEsMV0=","namespaces":["default"],"created_at":"2026-12-30T10:00:00.000Z","updated_at":"2026-12-30T10:00:00.000Z"}`

func TestManifestIsValid(t *testing.T) {
	m, err := platformsdk.ParseManifest(manifestJSON)
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range m.Contributes.Routes {
		if r.ID != "runArchive" && !r.HostValidation {
			t.Errorf("route %s is not host validated", r.ID)
		}
		if !strings.HasPrefix(r.Path, "/api/goNotes/") {
			t.Errorf("route %s is outside /api/goNotes", r.ID)
		}
	}
	if !m.HasTaskType(archiveTaskType) {
		t.Errorf("task type %s is not declared", archiveTaskType)
	}
}

func TestCreateUsesCurrentUser(t *testing.T) {
	h := newHarness(t, `{}`)
	h.host.on("/v1/savedObjects.client@1/create", func(map[string]any) (int, string) { return 200, `{"result":` + soObject + `}` })
	res := h.invoke("create", map[string]string{}, map[string]any{}, map[string]any{"title": "t", "body": "b"})
	if res.StatusCode != 200 || bodyOf(t, res)["id"] != "n1" {
		t.Fatalf("create: %+v", res)
	}
	call := h.host.callsTo("/v1/savedObjects.client@1/create")[0]
	attrs := call["attributes"].(map[string]any)
	if call["as"] != "currentUser" || call["type"] != noteType || attrs["archived"] != false || call["refresh"] != "wait_for" {
		t.Fatalf("create call: %v", call)
	}
}

func TestSavedObjectsOutcomesBecomeResponses(t *testing.T) {
	h := newHarness(t, `{}`)
	h.host.on("/v1/savedObjects.client@1/get", func(map[string]any) (int, string) {
		return 200, `{"error":{"code":"forbidden","statusCode":403,"error":"Forbidden","message":"Unable to get go-notes-note"}}`
	})
	res := h.invoke("get", map[string]string{"id": "n1"}, map[string]any{}, nil)
	if res.StatusCode != 403 || bodyOf(t, res)["message"] != "Unable to get go-notes-note" {
		t.Fatalf("get: %+v", res)
	}
}

func TestRateLimitedSurfacesAs429(t *testing.T) {
	h := newHarness(t, `{}`)
	h.host.on("/v1/savedObjects.client@1/find", func(map[string]any) (int, string) {
		return 429, `{"error":{"code":"rate_limited","message":"over quota","statusCode":429,"details":{"retryAfterMs":1500}}}`
	})
	res := h.invoke("list", map[string]string{}, map[string]any{}, nil)
	attrs, _ := bodyOf(t, res)["attributes"].(map[string]any)
	if res.StatusCode != 429 || attrs["code"] != "rate_limited" || attrs["retryAfterMs"] != float64(1500) {
		t.Fatalf("list: %+v", res)
	}
	if got := res.Headers["retry-after"]; len(got) != 1 || got[0] != "2" {
		t.Fatalf("retry-after %v", got)
	}
}

func TestListBuildsFind(t *testing.T) {
	h := newHarness(t, `{}`)
	h.host.on("/v1/savedObjects.client@1/find", func(map[string]any) (int, string) {
		return 200, `{"result":{"saved_objects":[` + soObject + `],"total":1,"page":2,"per_page":20}}`
	})
	res := h.invoke("list", map[string]string{}, map[string]any{"page": "2", "search": "hello", "archived": "true"}, nil)
	if res.StatusCode != 200 || bodyOf(t, res)["total"] != float64(1) {
		t.Fatalf("list: %+v", res)
	}
	call := h.host.callsTo("/v1/savedObjects.client@1/find")[0]
	if call["page"] != float64(2) || call["search"] != "hello" || call["filter"] != noteType+".attributes.archived: true" {
		t.Fatalf("find call: %v", call)
	}
}

func TestUpdateIsPartialAndReadsBack(t *testing.T) {
	h := newHarness(t, `{}`)
	h.host.on("/v1/savedObjects.client@1/update", func(map[string]any) (int, string) { return 200, `{"result":` + soObject + `}` })
	h.host.on("/v1/savedObjects.client@1/get", func(map[string]any) (int, string) { return 200, `{"result":` + soObject + `}` })
	res := h.invoke("update", map[string]string{"id": "n1"}, map[string]any{}, map[string]any{"pinned": true})
	if res.StatusCode != 200 {
		t.Fatalf("update: %+v", res)
	}
	attrs := h.host.callsTo("/v1/savedObjects.client@1/update")[0]["attributes"].(map[string]any)
	if len(attrs) != 1 || attrs["pinned"] != true {
		t.Fatalf("update attributes: %v", attrs)
	}
	if res := h.invoke("update", map[string]string{"id": "n1"}, map[string]any{}, map[string]any{}); res.StatusCode != 400 {
		t.Fatalf("empty update: %+v", res)
	}
}

func TestStartSchedulesTask(t *testing.T) {
	h := newHarness(t, `{"archiveInterval":"5m"}`)
	h.host.on("/v1/tasks@1/ensureScheduled", func(map[string]any) (int, string) {
		return 200, `{"id":"goNotes:archive","type":"goNotes:archive","schedule":{"interval":"5m"}}`
	})
	if status, body := h.post("/v1/start", h.envelope("background", nil)); status != 200 {
		t.Fatalf("start: %d %s", status, body)
	}
	call := h.host.callsTo("/v1/tasks@1/ensureScheduled")[0]
	if call["id"] != archiveTaskID || call["schedule"].(map[string]any)["interval"] != "5m" {
		t.Fatalf("ensureScheduled call: %v", call)
	}
}

// runTask runs the archive task with state stored at stateVersion (0: unversioned).
func (h *harness) runTask(state string, stateVersion int) (int, map[string]any) {
	task := map[string]any{"id": archiveTaskID, "type": archiveTaskType}
	req := h.envelope("background", task)
	req["task"] = map[string]any{"id": archiveTaskID, "type": archiveTaskType, "params": map[string]any{}, "state": json.RawMessage(state), "attempts": 1}
	if stateVersion != 0 {
		req["task"].(map[string]any)["stateSchemaVersion"] = stateVersion
	}
	status, out := h.post("/v1/tasks@1/run", req)
	var res map[string]any
	_ = json.Unmarshal([]byte(out), &res)
	return status, res
}

func TestArchiveRoundTripsState(t *testing.T) {
	h := newHarness(t, `{"staleAfter":"1h"}`)
	h.host.on("/v1/featureFlags@1/getValue", func(map[string]any) (int, string) { return 200, `{"value":true}` })
	stale := strings.Replace(soObject, `"namespaces":["default"]`, `"namespaces":["s2"]`, 1)
	h.host.on("/v1/savedObjects.client@1/find", func(map[string]any) (int, string) {
		return 200, `{"result":{"saved_objects":[` + stale + `],"total":1,"page":1,"per_page":100}}`
	})
	h.host.on("/v1/savedObjects.client@1/update", func(map[string]any) (int, string) { return 200, `{"result":` + soObject + `}` })

	status, res := h.runTask(`{"runs":4,"archived":{"total":7,"last":3}}`, 2)
	if status != 200 || res["stateSchemaVersion"] != float64(2) {
		t.Fatalf("run: %d %v", status, res)
	}
	state := res["state"].(map[string]any)
	archived := state["archived"].(map[string]any)
	if state["runs"] != float64(5) || archived["total"] != float64(8) || archived["last"] != float64(1) {
		t.Fatalf("state: %v", state)
	}
	find := h.host.callsTo("/v1/savedObjects.client@1/find")[0]
	if find["as"] != "internalUser" || !strings.Contains(find["filter"].(string), "updated_at <") {
		t.Fatalf("find: %v", find)
	}
	update := h.host.callsTo("/v1/savedObjects.client@1/update")[0]
	if update["as"] != "internalUser" || update["namespace"] != "s2" {
		t.Fatalf("update: %v", update)
	}
	event := h.host.callsTo("/v1/telemetry@1/reportEvent")[0]
	if event["eventType"] != archiveEvent {
		t.Fatalf("event: %v", event)
	}
}

// State stored by releases before 1.1.0 (unversioned, or version 1) is migrated to version 2.
func TestArchiveMigratesOlderState(t *testing.T) {
	h := newHarness(t, `{}`)
	h.host.on("/v1/featureFlags@1/getValue", func(map[string]any) (int, string) { return 200, `{"value":false}` })
	for _, version := range []int{0, 1} {
		status, res := h.runTask(`{"runs":4,"archivedTotal":7,"lastArchived":2,"skipped":1}`, version)
		if status != 200 || res["stateSchemaVersion"] != float64(2) {
			t.Fatalf("version %d: %d %v", version, status, res)
		}
		state := res["state"].(map[string]any)
		archived := state["archived"].(map[string]any)
		if state["runs"] != float64(5) || state["skipped"] != float64(2) || archived["total"] != float64(7) || state["archivedTotal"] != nil {
			t.Fatalf("version %d: state %v", version, state)
		}
	}
}

func TestArchiveHonorsFlag(t *testing.T) {
	h := newHarness(t, `{}`)
	h.host.on("/v1/featureFlags@1/getValue", func(map[string]any) (int, string) { return 200, `{"value":false}` })
	status, res := h.runTask(`{}`, 2)
	if status != 200 || res["state"].(map[string]any)["skipped"] != float64(1) {
		t.Fatalf("run: %d %v", status, res)
	}
	if n := len(h.host.callsTo("/v1/savedObjects.client@1/find")); n != 0 {
		t.Fatalf("find called %d times with the flag off", n)
	}
}

func TestArchiveFailsOnHostError(t *testing.T) {
	h := newHarness(t, `{}`)
	h.host.on("/v1/featureFlags@1/getValue", func(map[string]any) (int, string) {
		return 503, `{"error":{"code":"unavailable","message":"flags down","statusCode":503}}`
	})
	if status, res := h.runTask(`{}`, 2); status != 500 {
		t.Fatalf("run: %d %v", status, res)
	}
}

func TestBadConfigFailsInit(t *testing.T) {
	manifest, _ := platformsdk.ParseManifest(manifestJSON)
	p := newPlugin(manifest)
	if err := p.Setup(platformsdk.SetupContext{Config: json.RawMessage(`{"staleAfter":"soon"}`), Log: nil}); err == nil {
		t.Fatal("setup accepted a bad staleAfter")
	}
}
