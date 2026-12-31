/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

package platformsdk

import "encoding/json"

// Types of spec/plugin.openapi.yaml and spec/host.openapi.yaml, written by hand from the documents.

type HostInfo struct {
	KibanaVersion string `json:"kibanaVersion"`
	BuildFlavor   string `json:"buildFlavor"`
	Dev           bool   `json:"dev"`
	InstanceID    string `json:"instanceId"`
}

type HostDescriptor struct {
	Protocol []int               `json:"protocol"`
	Modules  map[string][]string `json:"modules"`
	Info     HostInfo            `json:"info"`
}

type InitRequest struct {
	PluginID string            `json:"pluginId"`
	Protocol int               `json:"protocol"`
	Modules  map[string]string `json:"modules"`
	Config   json.RawMessage   `json:"config"`
	Host     HostDescriptor    `json:"host"`
	LogLevel string            `json:"logLevel"`
}

type Ok struct {
	Ok bool `json:"ok"`
}

type Health struct {
	Status      string `json:"status"`
	PluginID    string `json:"pluginId"`
	Version     string `json:"version"`
	Protocol    int    `json:"protocol"`
	Initialized bool   `json:"initialized"`
}

type LicenseSnapshot struct {
	IsAvailable        bool   `json:"isAvailable"`
	IsActive           bool   `json:"isActive"`
	Type               string `json:"type,omitempty"`
	Status             string `json:"status,omitempty"`
	UID                string `json:"uid,omitempty"`
	ExpiryDateInMillis int64  `json:"expiryDateInMillis,omitempty"`
	Signature          string `json:"signature"`
}

type Principal struct {
	Username   string   `json:"username"`
	Roles      []string `json:"roles,omitempty"`
	ProfileUID string   `json:"profile_uid,omitempty"`
}

type CallbackHost struct {
	URL      string `json:"url"`
	Protocol int    `json:"protocol"`
}

type ElasticsearchAccess struct {
	Mode          string `json:"mode"`
	URL           string `json:"url,omitempty"`
	Authorization string `json:"authorization,omitempty"`
	ExpiresAt     int64  `json:"expiresAt,omitempty"`
}

// ScopeEnvelope is `scope` in a callback body. Token is a credential: never log it.
type ScopeEnvelope struct {
	ID            string              `json:"id"`
	Token         string              `json:"token"`
	Kind          string              `json:"kind"`
	Deadline      int64               `json:"deadline"`
	Principal     *Principal          `json:"principal"`
	Space         string              `json:"space,omitempty"`
	RequestID     string              `json:"requestId,omitempty"`
	Locale        string              `json:"locale"`
	License       *LicenseSnapshot    `json:"license,omitempty"`
	Elasticsearch ElasticsearchAccess `json:"elasticsearch"`
}

type CallbackEnvelope struct {
	Host  CallbackHost  `json:"host"`
	Scope ScopeEnvelope `json:"scope"`
}

type Event struct {
	Type string          `json:"type"`
	Data json.RawMessage `json:"data"`
}

type EventsRequest struct {
	CallbackEnvelope
	Events []Event `json:"events"`
}

// Request is SdkRequest: the end user request as Kibana forwards it.
type Request struct {
	Method     string                     `json:"method"`
	Path       string                     `json:"path"`
	Params     map[string]string          `json:"params"`
	Query      map[string]json.RawMessage `json:"query"`
	Body       json.RawMessage            `json:"body"`
	Headers    map[string]json.RawMessage `json:"headers"`
	APIVersion string                     `json:"apiVersion,omitempty"`
}

type InvokeRequest struct {
	CallbackEnvelope
	RouteID string  `json:"routeId"`
	Request Request `json:"request"`
}

// Response is SdkResponse. Body is any JSON value; for status >= 400 a string or
// {message, attributes?}.
type Response struct {
	StatusCode int               `json:"statusCode"`
	Body       any               `json:"body,omitempty"`
	Headers    map[string]string `json:"headers,omitempty"`
}

type invokeResponse struct {
	Response *Response `json:"response"`
}

type LogRecord struct {
	Timestamp string         `json:"@timestamp"`
	Level     string         `json:"level"`
	Message   string         `json:"message"`
	Logger    string         `json:"logger,omitempty"`
	Meta      map[string]any `json:"meta,omitempty"`
	ScopeID   string         `json:"scopeId,omitempty"`
}

type ElasticsearchRequest struct {
	As          string         `json:"as"`
	Method      string         `json:"method"`
	Path        string         `json:"path"`
	Querystring map[string]any `json:"querystring,omitempty"`
	Body        any            `json:"body,omitempty"`
	BulkBody    []any          `json:"bulkBody,omitempty"`
}

type ElasticsearchResponse struct {
	StatusCode int               `json:"statusCode"`
	Headers    map[string]string `json:"headers"`
	Body       json.RawMessage   `json:"body,omitempty"`
}

type Realm struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

type CurrentUser struct {
	Username               string   `json:"username"`
	Roles                  []string `json:"roles"`
	FullName               *string  `json:"full_name,omitempty"`
	Email                  *string  `json:"email,omitempty"`
	Enabled                bool     `json:"enabled"`
	ProfileUID             string   `json:"profile_uid,omitempty"`
	AuthenticationRealm    Realm    `json:"authentication_realm"`
	LookupRealm            Realm    `json:"lookup_realm"`
	AuthenticationProvider Realm    `json:"authentication_provider"`
	AuthenticationType     string   `json:"authentication_type"`
	APIKey                 *struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"api_key,omitempty"`
	ElasticCloudUser bool `json:"elastic_cloud_user"`
}
