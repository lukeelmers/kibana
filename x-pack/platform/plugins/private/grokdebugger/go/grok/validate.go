/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

package grok

import (
	"bytes"
	"encoding/json"
	"fmt"
	"unicode/utf16"

	"github.com/elastic/kibana/x-pack/platform/plugins/private/grokdebugger/go/platformsdk"
)

// The TypeScript plugin validates with @kbn/config-schema:
//
//	schema.object({
//	  pattern: schema.string({ maxLength: 10000 }),
//	  rawEvent: schema.string({ maxLength: 100000 }),
//	  customPatterns: schema.recordOf(schema.string({ maxLength: 1000 }), schema.string({ maxLength: 10000 }), { defaultValue: {} }),
//	})
//
// This file reproduces the messages config-schema produces for that schema, so 400 responses are
// identical. Only the first error is reported, in the order config-schema checks.

const (
	maxPatternLength    = 10000
	maxRawEventLength   = 100000
	maxCustomKeyLength  = 1000
	maxCustomValueLenth = 10000
)

type simulateBody struct {
	Pattern        string
	RawEvent       string
	CustomPatterns platformsdk.OrderedObject // values are JSON strings
}

// typeDetect names a JSON value the way config-schema's error messages do.
func typeDetect(raw json.RawMessage) string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return "undefined"
	}
	switch trimmed[0] {
	case '"':
		return "string"
	case '{':
		return "Object"
	case '[':
		return "Array"
	case 't', 'f':
		return "boolean"
	case 'n':
		return "null"
	default:
		return "number"
	}
}

// jsLength is String.prototype.length: UTF-16 code units.
func jsLength(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

func validateString(path string, raw json.RawMessage, maxLength int) (string, string) {
	if typeDetect(raw) != "string" {
		return "", fmt.Sprintf("[%s]: expected value of type [string] but got [%s]", path, typeDetect(raw))
	}
	var s string
	if err := json.Unmarshal(raw, &s); err != nil {
		return "", fmt.Sprintf("[%s]: expected value of type [string] but got [%s]", path, typeDetect(raw))
	}
	if n := jsLength(s); n > maxLength {
		return "", fmt.Sprintf("[%s]: value has length [%d] but it must have a maximum length of [%d].", path, n, maxLength)
	}
	return s, ""
}

// validateSimulateBody returns the parsed body, or the 400 message.
func validateSimulateBody(raw json.RawMessage) (*simulateBody, string) {
	const ns = "request body"
	// config-schema parses a string as JSON before checking objects and records.
	raw, ok := parseJSONString(raw)
	if !ok {
		return nil, fmt.Sprintf("[%s]: could not parse object value from json input", ns)
	}
	if typeDetect(raw) != "Object" {
		return nil, fmt.Sprintf("[%s]: expected a plain object value, but found [%s] instead.", ns, typeDetect(raw))
	}
	obj, err := platformsdk.ParseOrderedObject(raw)
	if err != nil {
		return nil, fmt.Sprintf("[%s]: expected a plain object value, but found [Object] instead.", ns)
	}
	fields := map[string]json.RawMessage{}
	for _, m := range obj {
		fields[m.Key] = m.Value
	}

	var body simulateBody
	var msg string
	if body.Pattern, msg = validateString(ns+".pattern", fields["pattern"], maxPatternLength); msg != "" {
		return nil, msg
	}
	if body.RawEvent, msg = validateString(ns+".rawEvent", fields["rawEvent"], maxRawEventLength); msg != "" {
		return nil, msg
	}
	if raw, present := fields["customPatterns"]; present {
		raw, ok := parseJSONString(raw)
		if !ok {
			return nil, fmt.Sprintf("[%s.customPatterns]: could not parse record value from json input", ns)
		}
		if typeDetect(raw) != "Object" {
			return nil, fmt.Sprintf("[%s.customPatterns]: expected value of type [object] but got [%s]", ns, typeDetect(raw))
		}
		custom, err := platformsdk.ParseOrderedObject(raw)
		if err != nil {
			return nil, fmt.Sprintf("[%s.customPatterns]: expected value of type [object] but got [Object]", ns)
		}
		for _, m := range custom {
			keyJSON, _ := json.Marshal(m.Key)
			if _, msg := validateString(fmt.Sprintf("%s.customPatterns.key(%s)", ns, keyJSON), keyJSON, maxCustomKeyLength); msg != "" {
				return nil, msg
			}
			if _, msg := validateString(fmt.Sprintf("%s.customPatterns.%s", ns, m.Key), m.Value, maxCustomValueLenth); msg != "" {
				return nil, msg
			}
		}
		body.CustomPatterns = custom
	}
	for _, m := range obj {
		switch m.Key {
		case "pattern", "rawEvent", "customPatterns":
		default:
			return nil, fmt.Sprintf("[%s.%s]: Additional properties are not allowed ('%s' was unexpected)", ns, m.Key, m.Key)
		}
	}
	if body.CustomPatterns == nil {
		body.CustomPatterns = platformsdk.OrderedObject{}
	}
	return &body, ""
}

// parseJSONString returns the JSON a string value contains, or the value itself when it is not a
// string. ok is false when the string is not valid JSON.
func parseJSONString(raw json.RawMessage) (json.RawMessage, bool) {
	if typeDetect(raw) != "string" {
		return raw, true
	}
	var s string
	if err := json.Unmarshal(raw, &s); err != nil {
		return nil, false
	}
	inner := json.RawMessage(s)
	if !json.Valid(inner) {
		return nil, false
	}
	return inner, true
}
