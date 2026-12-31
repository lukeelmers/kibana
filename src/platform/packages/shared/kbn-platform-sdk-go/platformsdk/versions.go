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
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// ProtocolVersion is the wire protocol this package speaks.
const ProtocolVersion = 1

var moduleVersionPattern = regexp.MustCompile(`^[1-9][0-9]*\.(0|[1-9][0-9]*)$`)

// ModuleVersion is a parsed "<major>.<minor>".
type ModuleVersion struct {
	Major int
	Minor int
}

func (v ModuleVersion) String() string { return fmt.Sprintf("%d.%d", v.Major, v.Minor) }

// ParseModuleVersion parses "<major>.<minor>" with major >= 1 and no leading zeros.
func ParseModuleVersion(s string) (ModuleVersion, error) {
	if !moduleVersionPattern.MatchString(s) {
		return ModuleVersion{}, fmt.Errorf("invalid module version %q", s)
	}
	major, minor, _ := strings.Cut(s, ".")
	ma, _ := strconv.Atoi(major)
	mi, _ := strconv.Atoi(minor)
	return ModuleVersion{Major: ma, Minor: mi}, nil
}

// Satisfies reports whether a served version satisfies a need: same major, minor not lower.
func Satisfies(need, served ModuleVersion) bool {
	return need.Major == served.Major && served.Minor >= need.Minor
}

// CheckInitModules verifies what the host sent in plugin_init: every need has a served version that
// satisfies it. It returns all reasons, sorted, so the log line is stable.
func CheckInitModules(needs map[string]string, served map[string]string) []string {
	var reasons []string
	for module, needStr := range needs {
		need, err := ParseModuleVersion(needStr)
		if err != nil {
			reasons = append(reasons, fmt.Sprintf("manifest need %s: %v", module, err))
			continue
		}
		servedStr, ok := served[module]
		if !ok {
			reasons = append(reasons, fmt.Sprintf("host serves no version of %s (needs %s)", module, needStr))
			continue
		}
		got, err := ParseModuleVersion(servedStr)
		if err != nil {
			reasons = append(reasons, fmt.Sprintf("host version of %s: %v", module, err))
			continue
		}
		if !Satisfies(need, got) {
			reasons = append(reasons, fmt.Sprintf("plugin needs %s@%s, host serves %s@%s", module, needStr, module, servedStr))
		}
	}
	sort.Strings(reasons)
	return reasons
}

// Negotiate checks the manifest against a full host descriptor (protocol and every served major),
// the way the host does before it calls init. It returns the chosen version per module.
func Negotiate(manifest *Manifest, host HostDescriptor) (map[string]string, []string) {
	var reasons []string
	if !slices.Contains(host.Protocol, manifest.Protocol) {
		reasons = append(reasons, fmt.Sprintf("plugin speaks protocol %d, host speaks %v", manifest.Protocol, host.Protocol))
	}
	chosen := map[string]string{}
	for module, needStr := range manifest.Needs {
		need, err := ParseModuleVersion(needStr)
		if err != nil {
			reasons = append(reasons, fmt.Sprintf("manifest need %s: %v", module, err))
			continue
		}
		servedList, ok := host.Modules[module]
		if !ok {
			reasons = append(reasons, fmt.Sprintf("host does not serve module %s", module))
			continue
		}
		found := false
		for _, s := range servedList {
			got, err := ParseModuleVersion(s)
			if err == nil && Satisfies(need, got) {
				chosen[module] = s
				found = true
				break
			}
		}
		if !found {
			reasons = append(reasons, fmt.Sprintf("plugin needs %s@%s, host serves %s %v", module, needStr, module, servedList))
		}
	}
	sort.Strings(reasons)
	return chosen, reasons
}
