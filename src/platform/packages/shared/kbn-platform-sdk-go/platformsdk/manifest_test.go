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
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// The contract's examples, shared with the TypeScript validators.
const examplesDir = "../../kbn-platform-sdk/spec/examples"

func readExamples(t *testing.T, kind string) map[string][]byte {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(examplesDir, kind, "*.json"))
	if err != nil || len(files) == 0 {
		t.Fatalf("no %s examples in %s (%v)", kind, examplesDir, err)
	}
	out := map[string][]byte{}
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		out[filepath.Base(f)] = raw
	}
	return out
}

// Every valid manifest of the contract is accepted. The runtime does not re-validate the schema
// (Kibana is authoritative, README "Implementing a plugin in another language" step 1).
func TestValidExamples(t *testing.T) {
	for name, raw := range readExamples(t, "valid") {
		if _, err := ParseManifest(raw); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// What the runtime itself refuses: anything that would make dispatch ambiguous or impossible.
func TestRuntimeManifestChecks(t *testing.T) {
	base := `"version":"1.0.0","protocol":1,"needs":{"http.routes":"1.0","tasks":"1.0"}`
	route := `{"id":"r","method":"get","path":"/api/a/r","security":{"authz":{"enabled":false,"reason":"x"}}}`
	cases := map[string]string{
		"bad id":          `{"id":"Bad",` + base + `,"contributes":{}}`,
		"bad version":     `{"id":"a","version":"1","protocol":1,"needs":{},"contributes":{}}`,
		"protocol 2":      `{"id":"a","version":"1.0.0","protocol":2,"needs":{},"contributes":{}}`,
		"bad need":        `{"id":"a","version":"1.0.0","protocol":1,"needs":{"x":"1"},"contributes":{}}`,
		"duplicate route": `{"id":"a",` + base + `,"contributes":{"routes":[` + route + `,` + route + `]}}`,
		"duplicate task":  `{"id":"a",` + base + `,"contributes":{"tasks":[{"type":"a:t","title":"t"},{"type":"a:t","title":"t"}]}}`,
		"not json":        `{`,
	}
	for name, raw := range cases {
		if _, err := ParseManifest([]byte(raw)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestManifestRawIsCompact(t *testing.T) {
	m, err := ParseManifest([]byte("{\n  \"id\": \"a\", \"version\": \"1.0.0\", \"protocol\": 1, \"needs\": {}, \"contributes\": {}\n}"))
	if err != nil {
		t.Fatal(err)
	}
	if string(m.Raw) != `{"id":"a","version":"1.0.0","protocol":1,"needs":{},"contributes":{}}` {
		t.Fatalf("raw %s", m.Raw)
	}
}

// The contract's wire examples (spec/examples/wire) survive a round trip through the runtime's
// types: every non-empty value in the example comes back, so no field name is misspelled.
func TestWireExamplesRoundTrip(t *testing.T) {
	type wire struct {
		Request  json.RawMessage `json:"request"`
		Response struct {
			Body json.RawMessage `json:"body"`
		} `json:"response"`
	}
	requests := map[string]func() any{
		"plugin_init.json":                    func() any { return &InitRequest{} },
		"http_routes_v1_invoke.json":          func() any { return &InvokeRequest{} },
		"tasks_v1_run.json":                   func() any { return &TasksRunRequest{} },
		"contract_v1_invoke.json":             func() any { return &ContractInvokeRequest{} },
		"plugin_deliver_events.json":          func() any { return &EventsRequest{} },
		"plugin_start.json":                   func() any { return &CallbackEnvelope{} },
		"elasticsearch_v1_request.json":       func() any { return &ElasticsearchRequest{} },
		"tasks_v1_ensure_scheduled.json":      func() any { return &TasksEnsureScheduledRequest{} },
		"saved_objects_client_v1_create.json": func() any { return &SavedObjectsCreate{} },
		"saved_objects_client_v1_update.json": func() any { return &SavedObjectsUpdate{} },
		"saved_objects_client_v1_find.json":   func() any { return &SavedObjectsFind{} },
	}
	responses := map[string]func() any{
		"elasticsearch_v1_request.json": func() any { return &ElasticsearchResponse{} },
		"saved_objects_client_v1_get.json": func() any {
			return &struct {
				Result *SavedObject `json:"result"`
			}{}
		},
		"saved_objects_client_v1_find.json": func() any {
			return &struct {
				Result *SavedObjectsFindResult `json:"result"`
			}{}
		},
		"saved_objects_client_v1_bulk_get.json": func() any {
			return &struct {
				Result *SavedObjectsBulkResult `json:"result"`
			}{}
		},
		"tasks_v1_ensure_scheduled.json": func() any {
			return &struct {
				Task ScheduledTask `json:"task"`
			}{}
		},
		"identity_v1_get_current_user.json": func() any {
			return &struct {
				User *CurrentUser `json:"user"`
			}{}
		},
		"host_get_descriptor.json": func() any { return &HostDescriptor{} },
		"tasks_v1_run.json":        func() any { return &TaskResult{} },
	}
	examples := readExamples(t, "wire")
	check := func(name, part string, raw json.RawMessage, target any) {
		if err := jsonv2.Unmarshal(raw, target); err != nil {
			t.Errorf("%s %s: %v", name, part, err)
			return
		}
		back, _ := encodeJSON(target)
		var want, got any
		_ = json.Unmarshal(raw, &want)
		_ = json.Unmarshal(back, &got)
		if path := missing(want, got, part); path != "" {
			t.Errorf("%s: %s lost in the round trip", name, path)
		}
	}
	for name, mk := range requests {
		var w wire
		if err := json.Unmarshal(examples[name], &w); err != nil || len(w.Request) == 0 {
			t.Fatalf("%s: %v", name, err)
		}
		check(name, "request", w.Request, mk())
	}
	for name, mk := range responses {
		var w wire
		if err := json.Unmarshal(examples[name], &w); err != nil || len(w.Response.Body) == 0 {
			t.Fatalf("%s: %v", name, err)
		}
		check(name, "response", w.Response.Body, mk())
	}
}

// missing returns the path of the first non-empty value of want that got lacks.
func missing(want, got any, path string) string {
	switch w := want.(type) {
	case map[string]any:
		g, _ := got.(map[string]any)
		for k, v := range w {
			if p := missing(v, g[k], path+"."+k); p != "" {
				return p
			}
		}
	case []any:
		g, _ := got.([]any)
		for i, v := range w {
			if i >= len(g) {
				return fmt.Sprintf("%s[%d]", path, i)
			}
			if p := missing(v, g[i], fmt.Sprintf("%s[%d]", path, i)); p != "" {
				return p
			}
		}
	default:
		if want == nil || want == false || want == "" || want == float64(0) {
			return ""
		}
		if fmt.Sprint(want) != fmt.Sprint(got) {
			return path
		}
	}
	return ""
}
