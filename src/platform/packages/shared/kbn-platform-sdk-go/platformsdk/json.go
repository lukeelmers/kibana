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
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
)

// encodeJSON encodes without HTML escaping, like JSON.stringify, and without a trailing newline.
func encodeJSON(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimRight(buf.Bytes(), "\n"), nil
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	payload, err := encodeJSON(v)
	if err != nil {
		status = http.StatusInternalServerError
		payload = []byte(`{"error":{"code":"internal_error","message":"could not encode the response","statusCode":500}}`)
	}
	w.Header().Set("content-type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(payload)
}

// Member is 1 key of an OrderedObject.
type Member struct {
	Key   string
	Value json.RawMessage
}

// OrderedObject is a JSON object that keeps its key order. JavaScript objects keep insertion order
// and Kibana renders them in that order, so Go code that reshapes objects from Elasticsearch must
// keep it too (map[string]any would sort the keys).
type OrderedObject []Member

// ParseOrderedObject decodes a JSON object, keeping key order. Values stay raw. A repeated key keeps
// its first position and its last value, like JSON.parse.
func ParseOrderedObject(data []byte) (OrderedObject, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	tok, err := dec.Token()
	if err != nil {
		return nil, err
	}
	if delim, ok := tok.(json.Delim); !ok || delim != '{' {
		return nil, errors.New("not a JSON object")
	}
	var obj OrderedObject
	index := map[string]int{}
	for dec.More() {
		keyTok, err := dec.Token()
		if err != nil {
			return nil, err
		}
		key, ok := keyTok.(string)
		if !ok {
			return nil, fmt.Errorf("unexpected token %v", keyTok)
		}
		var value json.RawMessage
		if err := dec.Decode(&value); err != nil {
			return nil, err
		}
		if i, seen := index[key]; seen {
			obj[i].Value = value
			continue
		}
		index[key] = len(obj)
		obj = append(obj, Member{Key: key, Value: value})
	}
	return obj, nil
}

// UnmarshalJSON decodes a JSON object keeping key order; null leaves it nil.
func (o *OrderedObject) UnmarshalJSON(data []byte) error {
	if string(bytes.TrimSpace(data)) == "null" {
		*o = nil
		return nil
	}
	obj, err := ParseOrderedObject(data)
	if err != nil {
		return err
	}
	if obj == nil {
		obj = OrderedObject{}
	}
	*o = obj
	return nil
}

// Without returns a copy without the given key.
func (o OrderedObject) Without(key string) OrderedObject {
	out := make(OrderedObject, 0, len(o))
	for _, m := range o {
		if m.Key != key {
			out = append(out, m)
		}
	}
	return out
}

// MarshalJSON writes the members in order.
func (o OrderedObject) MarshalJSON() ([]byte, error) {
	var buf bytes.Buffer
	buf.WriteByte('{')
	for i, m := range o {
		if i > 0 {
			buf.WriteByte(',')
		}
		key, err := encodeJSON(m.Key)
		if err != nil {
			return nil, err
		}
		buf.Write(key)
		buf.WriteByte(':')
		buf.Write(m.Value)
	}
	buf.WriteByte('}')
	return buf.Bytes(), nil
}
