/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

package platformsdk

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
)

// Manifest holds the fields of spec/manifest.schema.json that the runtime needs. Raw keeps the
// exact document, which is what GET /v1/manifest serves: the host deep-compares it with the
// manifest it registered.
type Manifest struct {
	ID          string            `json:"id"`
	Version     string            `json:"version"`
	Protocol    int               `json:"protocol"`
	Needs       map[string]string `json:"needs"`
	Permissions []string          `json:"permissions,omitempty"`
	Events      []string          `json:"events,omitempty"`
	Config      json.RawMessage   `json:"config,omitempty"`
	Contributes struct {
		Routes []ManifestRoute `json:"routes,omitempty"`
	} `json:"contributes"`
	Extensions *struct {
		Contributes *[]string `json:"contributes"`
	} `json:"extensions,omitempty"`

	Raw json.RawMessage `json:"-"`
}

// ManifestRoute is a route contribution. Only the fields the runtime uses are typed.
type ManifestRoute struct {
	ID       string          `json:"id"`
	Method   string          `json:"method"`
	Path     string          `json:"path"`
	Access   string          `json:"access,omitempty"`
	Security json.RawMessage `json:"security"`
	Versions []string        `json:"versions,omitempty"`
	Options  *struct {
		Timeout *struct {
			Payload    int `json:"payload,omitempty"`
			IdleSocket int `json:"idleSocket,omitempty"`
		} `json:"timeout,omitempty"`
		Body *struct {
			MaxBytes int64 `json:"maxBytes,omitempty"`
		} `json:"body,omitempty"`
		XsrfRequired *bool    `json:"xsrfRequired,omitempty"`
		Tags         []string `json:"tags,omitempty"`
		Summary      string   `json:"summary,omitempty"`
		Description  string   `json:"description,omitempty"`
	} `json:"options,omitempty"`
	Schemas json.RawMessage `json:"schemas,omitempty"`
}

var (
	pluginIDPattern  = regexp.MustCompile(`^[a-z][a-zA-Z0-9]*$`)
	semverPattern    = regexp.MustCompile(`^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$`)
	moduleNameRegexp = regexp.MustCompile(`^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)*$`)
	routeIDPattern   = regexp.MustCompile(`^[a-zA-Z0-9_.:-]+$`)
	routePathPattern = regexp.MustCompile(`^/[^?#\s]*$`)
)

// owners maps permissions, event types and contribution kinds to the module that owns them.
var owners = map[string]string{
	"permission:elasticsearch.internalUser": "elasticsearch",
	"event:licensing.changed":               "licensing",
	"contributes:routes":                    "http.routes",
}

// ParseManifest decodes and validates a manifest. It checks the structural rules a runtime relies
// on and the README's cross-field rules. It is not a full JSON Schema validator (the Go standard
// library has none); the host validates the registered manifest with the full schema anyway.
func ParseManifest(raw []byte) (*Manifest, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	var m Manifest
	if err := dec.Decode(&m); err != nil {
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
	if m.Extensions != nil && m.Extensions.Contributes == nil {
		add("extensions.contributes is required")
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
	requireNeed := func(key, what string) {
		if owner := owners[key]; owner != "" {
			if _, ok := m.Needs[owner]; !ok {
				add("%s requires needs.%s", what, owner)
			}
		} else {
			add("unknown %s", what)
		}
	}
	for _, p := range m.Permissions {
		requireNeed("permission:"+p, "permission "+p)
	}
	for _, e := range m.Events {
		requireNeed("event:"+e, "event "+e)
	}
	if len(m.Contributes.Routes) > 0 {
		requireNeed("contributes:routes", "contributes.routes")
	}
	ids := map[string]bool{}
	pairs := map[string]bool{}
	for i, r := range m.Contributes.Routes {
		if !routeIDPattern.MatchString(r.ID) {
			add("routes[%d].id %q is invalid", i, r.ID)
		}
		switch r.Method {
		case "get", "post", "put", "patch", "delete":
		default:
			add("routes[%d].method %q is invalid", i, r.Method)
		}
		if !routePathPattern.MatchString(r.Path) {
			add("routes[%d].path %q is invalid", i, r.Path)
		}
		if len(r.Security) == 0 || string(r.Security) == "null" {
			add("routes[%d].security is required", i)
		}
		if ids[r.ID] {
			add("duplicate route id %q", r.ID)
		}
		ids[r.ID] = true
		pair := r.Method + " " + r.Path
		if pairs[pair] {
			add("duplicate route %s", pair)
		}
		pairs[pair] = true
	}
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

// MaxBodyBytes is the largest body this plugin must accept: the Node runtime's 32 MiB, or more if
// a route raises options.body.maxBytes (plus room for the envelope).
func (m *Manifest) MaxBodyBytes() int64 {
	limit := int64(32 << 20)
	for _, r := range m.Contributes.Routes {
		if r.Options != nil && r.Options.Body != nil && r.Options.Body.MaxBytes*2 > limit {
			limit = r.Options.Body.MaxBytes * 2
		}
	}
	return limit
}

func (m *Manifest) subscribes(eventType string) bool {
	for _, e := range m.Events {
		if e == eventType {
			return true
		}
	}
	return false
}
