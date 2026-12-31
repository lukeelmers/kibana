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
	"strings"
	"testing"

	"github.com/elastic/kibana/x-pack/platform/plugins/private/grokdebugger/go/platformsdk"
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

// Messages observed from the TypeScript plugin (in_process placement) for the same bodies.
func TestValidationMessages(t *testing.T) {
	long := func(c string, n int) string { return strings.Repeat(c, n) }
	cases := []struct{ body, want string }{
		{`{"pattern":"%{WORD:w}"}`, "[request body.rawEvent]: expected value of type [string] but got [undefined]"},
		{`{"rawEvent":"x"}`, "[request body.pattern]: expected value of type [string] but got [undefined]"},
		{`{}`, "[request body.pattern]: expected value of type [string] but got [undefined]"},
		{`{"pattern":5,"rawEvent":"x"}`, "[request body.pattern]: expected value of type [string] but got [number]"},
		{`{"pattern":"x","rawEvent":null}`, "[request body.rawEvent]: expected value of type [string] but got [null]"},
		{`{"pattern":"x","rawEvent":{"a":1}}`, "[request body.rawEvent]: expected value of type [string] but got [Object]"},
		{`{"pattern":true,"rawEvent":"x","customPatterns":3}`, "[request body.pattern]: expected value of type [string] but got [boolean]"},
		{`{"pattern":"` + long("a", 10001) + `","rawEvent":"x"}`, "[request body.pattern]: value has length [10001] but it must have a maximum length of [10000]."},
		{`{"pattern":"` + long("a", 9999) + `😀","rawEvent":"x"}`, "[request body.pattern]: value has length [10001] but it must have a maximum length of [10000]."},
		{`{"pattern":"%{WORD:w}","rawEvent":"x","extra":1}`, "[request body.extra]: Additional properties are not allowed ('extra' was unexpected)"},
		{`{"pattern":"x","rawEvent":"x","b":1,"a":2}`, "[request body.b]: Additional properties are not allowed ('b' was unexpected)"},
		{`{"zzz":1,"pattern":"x"}`, "[request body.rawEvent]: expected value of type [string] but got [undefined]"},
		{`{"zz":1,"pattern":5,"rawEvent":"x"}`, "[request body.pattern]: expected value of type [string] but got [number]"},
		{`{"pattern":"x","rawEvent":"x","customPatterns":[]}`, "[request body.customPatterns]: expected value of type [object] but got [Array]"},
		{`{"pattern":"x","rawEvent":"x","customPatterns":null}`, "[request body.customPatterns]: expected value of type [object] but got [null]"},
		{`{"pattern":"x","rawEvent":"x","customPatterns":{"A":1}}`, "[request body.customPatterns.A]: expected value of type [string] but got [number]"},
		{`{"pattern":"x","rawEvent":"x","customPatterns":{"A":"ok","B":true}}`, "[request body.customPatterns.B]: expected value of type [string] but got [boolean]"},
		{`{"pattern":"x","rawEvent":"x","customPatterns":{"` + long("K", 1001) + `":"x"}}`, `[request body.customPatterns.key("` + long("K", 1001) + `")]: value has length [1001] but it must have a maximum length of [1000].`},
		{`{"pattern":"x","rawEvent":"x","customPatterns":{"A":"` + long("b", 10001) + `"}}`, "[request body.customPatterns.A]: value has length [10001] but it must have a maximum length of [10000]."},
		{`{"pattern":"x","rawEvent":"x","customPatterns":"nope"}`, "[request body.customPatterns]: could not parse record value from json input"},
		{`{"pattern":"x","rawEvent":"x","customPatterns":"[1]"}`, "[request body.customPatterns]: expected value of type [object] but got [Array]"},
		{`[]`, "[request body]: expected a plain object value, but found [Array] instead."},
		{`null`, "[request body]: expected a plain object value, but found [null] instead."},
		{``, "[request body]: expected a plain object value, but found [undefined] instead."},
		{`42`, "[request body]: expected a plain object value, but found [number] instead."},
		{`"hello"`, "[request body]: could not parse object value from json input"},
		{`"[1,2]"`, "[request body]: expected a plain object value, but found [Array] instead."},
	}
	for _, c := range cases {
		_, got := validateSimulateBody(json.RawMessage(c.body))
		if got != c.want {
			name := c.body
			if len(name) > 60 {
				name = name[:60] + "..."
			}
			t.Errorf("%s:\n got %q\nwant %q", name, got, c.want)
		}
	}
}

func TestValidBodies(t *testing.T) {
	body, msg := validateSimulateBody(json.RawMessage(`{"pattern":"%{FOO:f}","rawEvent":"abc","customPatterns":"{\"FOO\":\"[a-z]+\"}"}`))
	if msg != "" || body.Pattern != "%{FOO:f}" || encode(t, body.CustomPatterns) != `{"FOO":"[a-z]+"}` {
		t.Fatalf("%q %+v", msg, body)
	}
	body, msg = validateSimulateBody(json.RawMessage(`"{\"pattern\":\"p\",\"rawEvent\":\"r\"}"`))
	if msg != "" || body.RawEvent != "r" || encode(t, body.CustomPatterns) != `{}` {
		t.Fatalf("%q %+v", msg, body)
	}
}

func TestUpstreamRequest(t *testing.T) {
	body, _ := validateSimulateBody(json.RawMessage(`{"pattern":"%{MSG:m}","rawEvent":"<x>","customPatterns":{"Z":"z","A":"a"}}`))
	got := encode(t, upstreamRequest(body))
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
	// Validation runs before the license check, as in the TypeScript runtime.
	res, err = route(context.Background(), &platformsdk.Request{Body: json.RawMessage(`{}`)}, inactive)
	if err != nil || res.StatusCode != 400 {
		t.Fatalf("invalid body, inactive license: %+v %v", res, err)
	}
	if _, err := route(context.Background(), valid, &platformsdk.Scope{}); err == nil {
		t.Fatal("expected an error without a license snapshot")
	}
}

func TestManifest(t *testing.T) {
	m, err := platformsdk.ParseManifest(ManifestJSON())
	if err != nil {
		t.Fatal(err)
	}
	if m.ID != "grokdebugger" || len(m.Contributes.Routes) != 1 || m.Contributes.Routes[0].ID != "simulate" {
		t.Fatalf("%+v", m)
	}
}
