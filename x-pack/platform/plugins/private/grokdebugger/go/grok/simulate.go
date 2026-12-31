/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

// Package grok is the Grok Debugger server plugin: 1 route that runs a grok processor through the
// Elasticsearch ingest simulate API as the current user.
package grok

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/elastic/kibana/src/platform/packages/shared/kbn-platform-sdk-go/platformsdk"
)

// manifestJSON is this release's manifest, grok/manifest.json. The release ships the same file next
// to the binary and Kibana reads it (`placement.grokdebugger.manifestPath`), then checks by hash that
// the process serves it. Without manifestPath Kibana uses the manifest bundled with its build
// (../server/platform_sdk_manifest.json) and refuses this process unless the 2 hash the same.
//
//go:embed manifest.json
var manifestJSON []byte

// ManifestJSON returns the embedded manifest document.
func ManifestJSON() []byte { return manifestJSON }

const (
	inactiveLicenseMessage = "The Grok Debugger tool requires an active license."
	noMatchMessage         = "Provided Grok patterns do not match data in the input"
)

// NewPlugin returns the plugin for a manifest (normally ManifestJSON()).
func NewPlugin(manifest *platformsdk.Manifest) *platformsdk.Plugin {
	return &platformsdk.Plugin{
		Manifest: manifest,
		Routes: map[string]platformsdk.RouteHandler{
			"simulate": simulateRoute,
		},
	}
}

// simulateBody is the route's body. The route sets hostValidation (http.routes 1.1): Kibana checks
// it against the manifest schema and answers invalid input with 400 before calling us.
type simulateBody struct {
	Pattern        string                    `json:"pattern"`
	RawEvent       string                    `json:"rawEvent"`
	CustomPatterns platformsdk.OrderedObject `json:"customPatterns"` // values are JSON strings
}

func simulateRoute(ctx context.Context, req *platformsdk.Request, scope *platformsdk.Scope) (*platformsdk.Response, error) {
	var body simulateBody
	if err := req.DecodeBody(&body); err != nil {
		return nil, fmt.Errorf("body does not match the host-validated schema: %w", err)
	}
	if body.CustomPatterns == nil {
		body.CustomPatterns = platformsdk.OrderedObject{} // the schema's default
	}
	// The license wrapper of the TypeScript plugin's KibanaFramework.
	if scope.License == nil {
		return nil, errors.New("the request scope has no license snapshot; the manifest must need licensing")
	}
	if !scope.License.IsActive {
		return &platformsdk.Response{StatusCode: 403, Body: inactiveLicenseMessage}, nil
	}
	return simulate(ctx, &body, scope)
}

func simulate(ctx context.Context, body *simulateBody, scope *platformsdk.Scope) (*platformsdk.Response, error) {
	res, err := scope.AsCurrentUser().Request(ctx, "POST", "/_ingest/pipeline/_simulate", nil, upstreamRequest(body))
	if err != nil {
		return nil, err
	}
	if esErr := res.Err(); esErr != nil {
		return esErrorResponse(esErr), nil
	}
	out, err := fromUpstream(res.Body)
	if err != nil {
		return nil, err
	}
	return &platformsdk.Response{StatusCode: 200, Body: out}, nil
}

// upstreamRequest is GrokdebuggerRequest.upstreamJSON.
func upstreamRequest(body *simulateBody) map[string]any {
	return map[string]any{
		"pipeline": map[string]any{
			"description": "this is a grokdebugger simulation",
			"processors": []any{
				map[string]any{
					"grok": map[string]any{
						"field":               "rawEvent",
						"pattern_definitions": body.CustomPatterns,
						"patterns":            []string{body.Pattern},
					},
				},
			},
		},
		"docs": []any{
			map[string]any{
				"_index":  "grokdebugger",
				"_id":     "grokdebugger",
				"_source": map[string]any{"rawEvent": body.RawEvent},
			},
		},
	}
}

// grokResponse is GrokdebuggerResponse: structuredEvent first, then error ({} or a message).
type grokResponse struct {
	StructuredEvent platformsdk.OrderedObject `json:"structuredEvent"`
	Error           any                       `json:"error"`
}

// fromUpstream is GrokdebuggerResponse.fromUpstreamJSON.
func fromUpstream(raw json.RawMessage) (*grokResponse, error) {
	var parsed struct {
		Docs []struct {
			Error json.RawMessage `json:"error"`
			Doc   *struct {
				Source json.RawMessage `json:"_source"`
			} `json:"doc"`
		} `json:"docs"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, fmt.Errorf("unexpected simulate response: %w", err)
	}
	if len(parsed.Docs) == 0 {
		return nil, errors.New("unexpected simulate response: no docs")
	}
	doc := parsed.Docs[0]
	if !isEmpty(doc.Error) {
		return &grokResponse{StructuredEvent: platformsdk.OrderedObject{}, Error: noMatchMessage}, nil
	}
	source := platformsdk.OrderedObject{}
	if doc.Doc != nil && len(doc.Doc.Source) > 0 && string(doc.Doc.Source) != "null" {
		var err error
		if source, err = platformsdk.ParseOrderedObject(doc.Doc.Source); err != nil {
			return nil, fmt.Errorf("unexpected simulate _source: %w", err)
		}
	}
	return &grokResponse{StructuredEvent: source.Without("rawEvent"), Error: struct{}{}}, nil
}

// isEmpty is lodash isEmpty for a JSON value: absent, null, {}, [], "" and every number or boolean.
func isEmpty(raw json.RawMessage) bool {
	if len(raw) == 0 {
		return true
	}
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		return true
	}
	switch t := v.(type) {
	case map[string]any:
		return len(t) == 0
	case []any:
		return len(t) == 0
	case string:
		return t == ""
	default:
		return true
	}
}

type esErrorAttributes struct {
	Error  json.RawMessage `json:"error,omitempty"`
	Causes *[]string       `json:"causes,omitempty"`
}

type esErrorBody struct {
	Message    string            `json:"message"`
	Attributes esErrorAttributes `json:"attributes"`
}

// esErrorResponse is handleEsError for a ResponseError.
func esErrorResponse(esErr *platformsdk.ResponseError) *platformsdk.Response {
	var parsed struct {
		Error json.RawMessage `json:"error"`
	}
	_ = json.Unmarshal(esErr.Body, &parsed)

	var errObj struct {
		Reason   string          `json:"reason"`
		CausedBy json.RawMessage `json:"caused_by"`
	}
	_ = json.Unmarshal(parsed.Error, &errObj) // fails harmlessly when error is not an object

	var causedByReason string
	var causedBy struct {
		Reason string `json:"reason"`
	}
	if json.Unmarshal(errObj.CausedBy, &causedBy) == nil {
		causedByReason = causedBy.Reason
	}

	message := errObj.Reason
	if message == "" {
		message = causedByReason
	}
	if message == "" {
		message = esErr.Error()
	}
	if message == "" {
		message = "Unknown error"
	}

	attributes := esErrorAttributes{}
	if len(parsed.Error) > 0 && string(parsed.Error) != "null" {
		attributes.Error = parsed.Error
	}
	if truthy(errObj.CausedBy) {
		causes := esCauses(parsed.Error)
		attributes.Causes = &causes
	}
	return &platformsdk.Response{
		StatusCode: esErr.StatusCode,
		Body:       esErrorBody{Message: message, Attributes: attributes},
	}
}

// esCauses is getEsCause: the chain of caused_by reasons, empty ones dropped.
func esCauses(raw json.RawMessage) []string {
	causes := []string{}
	for {
		var node struct {
			CausedBy json.RawMessage `json:"caused_by"`
		}
		if json.Unmarshal(raw, &node) != nil || !truthy(node.CausedBy) {
			return causes
		}
		var next struct {
			Reason string `json:"reason"`
		}
		_ = json.Unmarshal(node.CausedBy, &next)
		if next.Reason != "" {
			causes = append(causes, next.Reason)
		}
		raw = node.CausedBy
	}
}

// truthy is JavaScript truthiness for a JSON value.
func truthy(raw json.RawMessage) bool {
	if len(raw) == 0 {
		return false
	}
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return false
	}
	switch t := v.(type) {
	case nil:
		return false
	case bool:
		return t
	case float64:
		return t != 0
	case string:
		return t != ""
	default:
		return true
	}
}
