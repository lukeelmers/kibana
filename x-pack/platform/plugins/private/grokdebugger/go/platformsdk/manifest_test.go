/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

package platformsdk

import (
	"os"
	"path/filepath"
	"testing"
)

// The contract's example manifests, shared with the TypeScript validators.
const examplesDir = "../../../../../../../src/platform/packages/shared/kbn-platform-sdk/spec/examples"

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

func TestValidExamples(t *testing.T) {
	for name, raw := range readExamples(t, "valid") {
		if _, err := ParseManifest(raw); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// ParseManifest is not a full JSON Schema validator. These are the invalid examples it does not
// catch (all of them are deep inside route security or schemas, which the runtime never reads).
// The host validates the registered manifest with the full schema.
var knownMisses = map[string]bool{
	"authz_disabled_without_reason.json": true,
	"s7_authc_enabled_bogus.json":        true,
	"s7_bad_required_privileges.json":    true,
	"s7_negative_timeout.json":           true,
	"s7_unknown_schemas_key.json":        true,
}

func TestInvalidExamples(t *testing.T) {
	for _, kind := range []string{"invalid", "invalid_semantic"} {
		for name, raw := range readExamples(t, kind) {
			_, err := ParseManifest(raw)
			switch {
			case err == nil && !knownMisses[name]:
				t.Errorf("%s/%s: expected an error", kind, name)
			case err != nil && knownMisses[name]:
				t.Errorf("%s/%s: now rejected (%v); remove it from knownMisses", kind, name, err)
			}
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
