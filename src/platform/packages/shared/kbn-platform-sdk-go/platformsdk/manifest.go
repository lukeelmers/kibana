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
	"regexp"
	"slices"
	"strings"
)

// Manifest holds the fields of spec/manifest.schema.json that the runtime uses. Raw keeps the exact
// document, which is what GET /v1/manifest serves: the host compares it with the manifest it
// registered as a JSON value.
//
// Kibana validates the registered manifest (schema and rules R1-R9) and is authoritative, so the
// runtime only checks what it relies on to dispatch callbacks.
type Manifest struct {
	ID          string            `json:"id"`
	Version     string            `json:"version"`
	Protocol    int               `json:"protocol"`
	Needs       map[string]string `json:"needs"`
	Permissions []string          `json:"permissions,omitempty"`
	Events      []string          `json:"events,omitempty"`
	Contributes struct {
		Routes          []ManifestRoute `json:"routes,omitempty"`
		SavedObjectType []struct {
			Name string `json:"name"`
		} `json:"savedObjectTypes,omitempty"`
		Tasks []struct {
			Type               string `json:"type"`
			StateSchemaVersion int    `json:"stateSchemaVersion,omitempty"`
		} `json:"tasks,omitempty"`
		TelemetryEvents []struct {
			EventType string `json:"eventType"`
		} `json:"telemetryEvents,omitempty"`
		FeatureFlags []struct {
			Key  string `json:"key"`
			Type string `json:"type"`
		} `json:"featureFlags,omitempty"`
		ContractMethods []struct {
			Name  string `json:"name"`
			Scope string `json:"scope"`
		} `json:"contractMethods,omitempty"`
		ContractEvents []struct {
			Name string `json:"name"`
		} `json:"contractEvents,omitempty"`
	} `json:"contributes"`

	Raw json.RawMessage `json:"-"`
}

// ManifestRoute is a route contribution. Only the fields the runtime uses are typed.
type ManifestRoute struct {
	ID             string `json:"id"`
	Method         string `json:"method"`
	Path           string `json:"path"`
	HostValidation bool   `json:"hostValidation,omitempty"`
	Options        *struct {
		Body *struct {
			MaxBytes int64 `json:"maxBytes,omitempty"`
		} `json:"body,omitempty"`
	} `json:"options,omitempty"`
}

var (
	pluginIDPattern  = regexp.MustCompile(`^[a-z][a-zA-Z0-9]*$`)
	semverPattern    = regexp.MustCompile(`^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$`)
	moduleNameRegexp = regexp.MustCompile(`^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)*$`)
)

// ParseManifest decodes a manifest and checks the parts the runtime depends on: identity, needs,
// and unique ids for everything it dispatches (routes, task types, contract methods).
func ParseManifest(raw []byte) (*Manifest, error) {
	var m Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, fmt.Errorf("manifest: %w", err)
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, raw); err != nil {
		return nil, fmt.Errorf("manifest: %w", err)
	}
	m.Raw = compact.Bytes()
	if err := m.validate(); err != nil {
		return nil, err
	}
	return &m, nil
}

func (m *Manifest) validate() error {
	var errs []string
	add := func(format string, args ...any) { errs = append(errs, fmt.Sprintf(format, args...)) }

	if !pluginIDPattern.MatchString(m.ID) {
		add("id %q must match %s", m.ID, pluginIDPattern)
	}
	if !semverPattern.MatchString(m.Version) {
		add("version %q is not semver", m.Version)
	}
	if m.Protocol != ProtocolVersion {
		add("protocol must be %d", ProtocolVersion)
	}
	if m.Needs == nil {
		add("needs is required")
	}
	for name, version := range m.Needs {
		if !moduleNameRegexp.MatchString(name) {
			add("needs: invalid module name %q", name)
		}
		if _, err := ParseModuleVersion(version); err != nil {
			add("needs.%s: %v", name, err)
		}
	}
	unique := func(kind string, names []string) {
		seen := map[string]bool{}
		for _, n := range names {
			if n == "" {
				add("%s: empty name", kind)
			} else if seen[n] {
				add("%s: duplicate %q", kind, n)
			}
			seen[n] = true
		}
	}
	var routeIDs, pairs, taskTypes, methods []string
	for _, r := range m.Contributes.Routes {
		routeIDs = append(routeIDs, r.ID)
		pairs = append(pairs, r.Method+" "+r.Path)
	}
	for _, t := range m.Contributes.Tasks {
		taskTypes = append(taskTypes, t.Type)
	}
	for _, c := range m.Contributes.ContractMethods {
		methods = append(methods, c.Name)
	}
	unique("routes", routeIDs)
	unique("route method and path", pairs)
	unique("tasks", taskTypes)
	unique("contractMethods", methods)
	if len(errs) > 0 {
		return errors.New("invalid manifest: " + strings.Join(errs, "; "))
	}
	return nil
}

// Route returns the route with the given id.
func (m *Manifest) Route(id string) (*ManifestRoute, bool) {
	for i := range m.Contributes.Routes {
		if m.Contributes.Routes[i].ID == id {
			return &m.Contributes.Routes[i], true
		}
	}
	return nil, false
}

// HasTaskType reports whether the manifest declares the task type.
func (m *Manifest) HasTaskType(taskType string) bool {
	for _, t := range m.Contributes.Tasks {
		if t.Type == taskType {
			return true
		}
	}
	return false
}

// TaskStateSchemaVersion returns the stateSchemaVersion a task type declares (0: none).
func (m *Manifest) TaskStateSchemaVersion(taskType string) int {
	for _, t := range m.Contributes.Tasks {
		if t.Type == taskType {
			return t.StateSchemaVersion
		}
	}
	return 0
}

// ContractMethodScope returns the declared scope kind of a contract method.
func (m *Manifest) ContractMethodScope(name string) (string, bool) {
	for _, c := range m.Contributes.ContractMethods {
		if c.Name == name {
			return c.Scope, true
		}
	}
	return "", false
}

// MaxBodyBytes is the largest callback body this plugin accepts: the spec asks for the largest
// route maxBytes (default 1 MiB) plus 1 MiB of envelope; like the Node runtime we accept 32 MiB, or
// more when a route raises maxBytes.
func (m *Manifest) MaxBodyBytes() int64 {
	limit := int64(32 << 20)
	for _, r := range m.Contributes.Routes {
		if r.Options != nil && r.Options.Body != nil && r.Options.Body.MaxBytes+(1<<20) > limit {
			limit = r.Options.Body.MaxBytes + (1 << 20)
		}
	}
	return limit
}

func (m *Manifest) subscribes(eventType string) bool { return slices.Contains(m.Events, eventType) }
