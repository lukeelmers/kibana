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
	"encoding/json"
	"errors"
)

// Types of spec/plugin.openapi.yaml and spec/host.openapi.yaml, written by hand from the documents.
// Module request and response types live next to their client (savedobjects.go, modules.go).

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
	// StdoutCaptured is required by the spec; a runtime treats a missing value as true.
	StdoutCaptured *bool `json:"stdoutCaptured"`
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
	// InstanceID is the server uuid of the Kibana that sent the callback. Per-Kibana state is kept
	// by it.
	InstanceID string `json:"instanceId"`
}

type ElasticsearchAccess struct {
	Mode          string `json:"mode"`
	URL           string `json:"url,omitempty"`
	Authorization string `json:"authorization,omitempty"`
	ExpiresAt     int64  `json:"expiresAt,omitempty"`
}

// TaskScope is `scope.task`: the task a background scope was opened for (task runs only).
type TaskScope struct {
	ID             string `json:"id"`
	Type           string `json:"type"`
	HasCredentials bool   `json:"hasCredentials"`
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
	Task          *TaskScope          `json:"task,omitempty"`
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

// Values is a map of header or query values: the spec allows a string or an array of strings.
type Values map[string][]string

// UnmarshalJSON accepts a string or an array of strings per key.
func (v *Values) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	out := make(Values, len(raw))
	for k, value := range raw {
		var one string
		if err := json.Unmarshal(value, &one); err == nil {
			out[k] = []string{one}
			continue
		}
		var many []string
		if err := json.Unmarshal(value, &many); err != nil {
			return errors.New("values must be strings or arrays of strings")
		}
		out[k] = many
	}
	*v = out
	return nil
}

// MarshalJSON writes 1 value as a string and several as an array.
func (v Values) MarshalJSON() ([]byte, error) {
	out := make(map[string]any, len(v))
	for k, values := range v {
		if len(values) == 1 {
			out[k] = values[0]
		} else {
			out[k] = values
		}
	}
	return encodeJSON(out)
}

// Get returns the first value for key, or "".
func (v Values) Get(key string) string {
	if values := v[key]; len(values) > 0 {
		return values[0]
	}
	return ""
}

// Request is SdkRequest: the end user request as Kibana forwards it.
type Request struct {
	Method     string            `json:"method"`
	Path       string            `json:"path"`
	Params     map[string]string `json:"params"`
	Query      Values            `json:"query"`
	Body       json.RawMessage   `json:"body"`
	Headers    Values            `json:"headers"`
	APIVersion string            `json:"apiVersion,omitempty"`
}

// DecodeBody decodes the JSON body into out. With hostValidation the body already matches the
// route's schema.
func (r *Request) DecodeBody(out any) error {
	if len(r.Body) == 0 {
		return json.Unmarshal([]byte("null"), out)
	}
	return json.Unmarshal(r.Body, out)
}

type InvokeRequest struct {
	CallbackEnvelope
	RouteID string  `json:"routeId"`
	Request Request `json:"request"`
}

// Response is SdkResponse. Body is any JSON value; for status >= 400 a string or
// {message, attributes?}.
type Response struct {
	StatusCode int    `json:"statusCode"`
	Body       any    `json:"body,omitempty"`
	Headers    Values `json:"headers,omitempty"`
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

// TaskInstance is the task Task Manager claimed (tasks_v1_run).
type TaskInstance struct {
	ID          string          `json:"id"`
	Type        string          `json:"type"`
	Params      json.RawMessage `json:"params"`
	State       json.RawMessage `json:"state"`
	Attempts    int             `json:"attempts"`
	RunAt       string          `json:"runAt,omitempty"`
	ScheduledAt string          `json:"scheduledAt,omitempty"`
	StartedAt   *string         `json:"startedAt,omitempty"`
	RetryAt     *string         `json:"retryAt,omitempty"`
	Schedule    *TaskSchedule   `json:"schedule,omitempty"`
	// StateSchemaVersion is the version State was stored at, when the task type declares
	// stateSchemaVersion. 0: stored before versioning (or the type declares none).
	StateSchemaVersion int `json:"stateSchemaVersion,omitzero"`
}

type TasksRunRequest struct {
	CallbackEnvelope
	Task TaskInstance `json:"task"`
}

// TaskResult is the answer to a task run. A nil State keeps the task's state.
//
// When the task type declares stateSchemaVersion, State must be at that version. The runtime fills
// StateSchemaVersion with the declared version when it is 0.
type TaskResult struct {
	State              any    `json:"state,omitempty"`
	RunAt              string `json:"runAt,omitempty"`
	StateSchemaVersion int    `json:"stateSchemaVersion,omitzero"`
}

type ContractInvokeRequest struct {
	CallbackEnvelope
	Method string            `json:"method"`
	Args   []json.RawMessage `json:"args"`
}

type contractInvokeResponse struct {
	Result any `json:"result,omitempty"`
}
