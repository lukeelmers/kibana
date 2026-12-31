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
	"reflect"
	"testing"
)

func TestParseModuleVersion(t *testing.T) {
	for _, s := range []string{"1.0", "1.3", "12.40"} {
		if _, err := ParseModuleVersion(s); err != nil {
			t.Errorf("%q: %v", s, err)
		}
	}
	for _, s := range []string{"0.1", "1", "1.01", "01.0", "1.0.0", "v1.0", "", "1.x"} {
		if _, err := ParseModuleVersion(s); err == nil {
			t.Errorf("%q: expected an error", s)
		}
	}
}

func TestSatisfies(t *testing.T) {
	cases := []struct {
		need, served string
		want         bool
	}{
		{"1.2", "1.3", true},
		{"1.2", "1.2", true},
		{"1.2", "1.1", false},
		{"1.2", "2.0", false},
		{"2.0", "1.9", false},
	}
	for _, c := range cases {
		need, _ := ParseModuleVersion(c.need)
		served, _ := ParseModuleVersion(c.served)
		if got := Satisfies(need, served); got != c.want {
			t.Errorf("need %s served %s: got %v", c.need, c.served, got)
		}
	}
}

func TestCheckInitModules(t *testing.T) {
	needs := map[string]string{"elasticsearch": "1.2", "licensing": "1.0"}
	if reasons := CheckInitModules(needs, map[string]string{"elasticsearch": "1.3", "licensing": "1.0"}); len(reasons) != 0 {
		t.Fatalf("unexpected reasons %v", reasons)
	}
	reasons := CheckInitModules(needs, map[string]string{"elasticsearch": "1.1"})
	want := []string{
		"host serves no version of licensing (needs 1.0)",
		"plugin needs elasticsearch@1.2, host serves elasticsearch@1.1",
	}
	if !reflect.DeepEqual(reasons, want) {
		t.Fatalf("got %v", reasons)
	}
}

func TestNegotiate(t *testing.T) {
	m := &Manifest{Protocol: 1, Needs: map[string]string{"elasticsearch": "1.2", "http.routes": "1.0"}}
	host := HostDescriptor{Protocol: []int{1}, Modules: map[string][]string{
		"elasticsearch": {"2.0", "1.3"},
		"http.routes":   {"1.0"},
	}}
	chosen, reasons := Negotiate(m, host)
	if len(reasons) != 0 || chosen["elasticsearch"] != "1.3" || chosen["http.routes"] != "1.0" {
		t.Fatalf("chosen %v reasons %v", chosen, reasons)
	}

	m.Needs["elasticsearch"] = "1.4"
	m.Needs["spaces"] = "1.0"
	_, reasons = Negotiate(m, HostDescriptor{Protocol: []int{2}, Modules: host.Modules})
	if len(reasons) != 3 {
		t.Fatalf("expected protocol, version and missing module reasons, got %v", reasons)
	}
}
