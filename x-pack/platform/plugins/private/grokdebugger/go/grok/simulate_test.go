/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

package grok

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/elastic/kibana/src/platform/packages/shared/kbn-platform-sdk-go/platformsdk"
)

func encode(t *testing.T, v any) string {
	t.Helper()
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(buf.String())
}

func TestUpstreamRequest(t *testing.T) {
	var body simulateBody
	req := &platformsdk.Request{Body: json.RawMessage(`{"pattern":"%{MSG:m}","rawEvent":"<x>","customPatterns":{"Z":"z","A":"a"}}`)}
	if err := req.DecodeBody(&body); err != nil {
		t.Fatal(err)
	}
	got := encode(t, upstreamRequest(&body))
	want := `{"docs":[{"_id":"grokdebugger","_index":"grokdebugger","_source":{"rawEvent":"<x>"}}],"pipeline":{"description":"this is a grokdebugger simulation","processors":[{"grok":{"field":"rawEvent","pattern_definitions":{"Z":"z","A":"a"},"patterns":["%{MSG:m}"]}}]}}`
	if got != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
}

func TestFromUpstreamKeepsOrder(t *testing.T) {
	res, err := fromUpstream(json.RawMessage(`{"docs":[{"doc":{"_index":"grokdebugger","_id":"grokdebugger","_source":{"duration":"0.043","rawEvent":"55.3.244.1","source":{"ip":"1.2.3.4"},"bytes":15824}}}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if got := encode(t, res); got != `{"structuredEvent":{"duration":"0.043","source":{"ip":"1.2.3.4"},"bytes":15824},"error":{}}` {
		t.Fatal(got)
	}
}

func TestFromUpstreamNoMatch(t *testing.T) {
	res, err := fromUpstream(json.RawMessage(`{"docs":[{"error":{"type":"illegal_argument_exception","reason":"Provided Grok expressions do not match field value: [x]"}}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if got := encode(t, res); got != `{"structuredEvent":{},"error":"Provided Grok patterns do not match data in the input"}` {
		t.Fatal(got)
	}
	if _, err := fromUpstream(json.RawMessage(`{"docs":[]}`)); err == nil {
		t.Fatal("expected an error for an empty docs array")
	}
}

func TestEsErrorResponse(t *testing.T) {
	cases := []struct {
		status int
		body   string
		want   string
	}{
		{400, `{"error":{"root_cause":[{"type":"parse_exception","reason":"bad"}],"type":"parse_exception","reason":"bad"},"status":400}`,
			`{"message":"bad","attributes":{"error":{"root_cause":[{"type":"parse_exception","reason":"bad"}],"type":"parse_exception","reason":"bad"}}}`},
		{500, `{"error":{"type":"a","reason":"","caused_by":{"type":"b","reason":"inner","caused_by":{"type":"c","reason":"","caused_by":{"type":"d","reason":"deepest"}}}}}`,
			`{"message":"inner","attributes":{"error":{"type":"a","reason":"","caused_by":{"type":"b","reason":"inner","caused_by":{"type":"c","reason":"","caused_by":{"type":"d","reason":"deepest"}}}},"causes":["inner","deepest"]}}`},
		{500, `{"error":{"type":"a","caused_by":{"type":"b"}}}`,
			"{\"message\":\"a\\n\\tCaused by:\\n\\t\\tb: undefined\",\"attributes\":{\"error\":{\"type\":\"a\",\"caused_by\":{\"type\":\"b\"}},\"causes\":[]}}"},
		{401, `{"error":"plain string error"}`,
			`{"message":"{\"error\":\"plain string error\"}","attributes":{"error":"plain string error"}}`},
		{502, `"Bad Gateway"`, `{"message":"Bad Gateway","attributes":{}}`},
	}
	for _, c := range cases {
		res := &platformsdk.ElasticsearchResponse{StatusCode: c.status, Body: json.RawMessage(c.body)}
		out := esErrorResponse(res.Err())
		if out.StatusCode != c.status {
			t.Errorf("status %d", out.StatusCode)
		}
		if got := encode(t, out.Body); got != c.want {
			t.Errorf("%s:\n got %s\nwant %s", c.body, got, c.want)
		}
	}
}

func TestLicense(t *testing.T) {
	m, err := platformsdk.ParseManifest(ManifestJSON())
	if err != nil {
		t.Fatal(err)
	}
	route := NewPlugin(m).Routes["simulate"]
	valid := &platformsdk.Request{Body: json.RawMessage(`{"pattern":"p","rawEvent":"r"}`)}
	inactive := &platformsdk.Scope{License: &platformsdk.LicenseSnapshot{IsAvailable: true, IsActive: false}}

	res, err := route(context.Background(), valid, inactive)
	if err != nil || res.StatusCode != 403 || res.Body != inactiveLicenseMessage {
		t.Fatalf("inactive: %+v %v", res, err)
	}
	// Kibana validates the body before the callback (hostValidation), so a 400 still wins over the
	// license 403 as in the TypeScript plugin. A body that slipped through is a handler failure.
	if _, err := route(context.Background(), &platformsdk.Request{Body: json.RawMessage(`[]`)}, inactive); err == nil {
		t.Fatal("expected an error for a body that does not match the schema")
	}
	if _, err := route(context.Background(), valid, &platformsdk.Scope{}); err == nil {
		t.Fatal("expected an error without a license snapshot")
	}
}

// The embedded copy must equal the manifest Kibana registers, as a JSON value.
// The Go release ships its own manifest file (Kibana reads it from `manifestPath`), so it may differ
// from the manifest bundled with the Kibana build. The Grok Debugger UI in that build still calls the
// routes the bundled manifest declares, so the release must serve each of them.
func TestServesTheBundledRoutes(t *testing.T) {
	bundled, err := os.ReadFile("../../server/platform_sdk_manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	var b struct {
		ID          string `json:"id"`
		Contributes struct {
			Routes []struct{ ID, Method, Path string } `json:"routes"`
		} `json:"contributes"`
	}
	if err := json.Unmarshal(bundled, &b); err != nil {
		t.Fatal(err)
	}
	m, err := platformsdk.ParseManifest(ManifestJSON())
	if err != nil {
		t.Fatal(err)
	}
	if m.ID != b.ID {
		t.Fatalf("id %q, the bundled manifest is %q", m.ID, b.ID)
	}
	for _, want := range b.Contributes.Routes {
		got, ok := m.Route(want.ID)
		if !ok || got.Method != want.Method || got.Path != want.Path {
			t.Errorf("route %s %s %s is not served", want.ID, want.Method, want.Path)
		}
	}
}

func TestManifest(t *testing.T) {
	m, err := platformsdk.ParseManifest(ManifestJSON())
	if err != nil {
		t.Fatal(err)
	}
	if m.ID != "grokdebugger" || len(m.Contributes.Routes) != 1 || m.Contributes.Routes[0].ID != "simulate" || !m.Contributes.Routes[0].HostValidation {
		t.Fatalf("%+v", m)
	}
}
