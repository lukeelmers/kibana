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
	"context"
	"encoding/json"
	"fmt"
	"net/http"
)

// Host calls of the tasks, telemetry, featureFlags and contract modules (host.openapi.yaml).

type TaskSchedule struct {
	Interval string `json:"interval"`
}

// TasksEnsureScheduledRequest is tasks_v1_ensureScheduled's body. The id is mapped into the
// plugin's namespace by Kibana; the answer carries the stored id.
type TasksEnsureScheduledRequest struct {
	ID               string        `json:"id"`
	Type             string        `json:"type"`
	Params           any           `json:"params,omitempty"`
	State            any           `json:"state,omitempty"`
	Schedule         *TaskSchedule `json:"schedule,omitempty"`
	RunAt            string        `json:"runAt,omitempty"`
	Scope            []string      `json:"scope,omitempty"`
	Credentials      string        `json:"credentials,omitempty"` // "none" or "request"
	RegenerateAPIKey bool          `json:"regenerateApiKey,omitempty"`
}

// ScheduledTask is what tasks_v1_ensureScheduled answers.
type ScheduledTask struct {
	ID       string        `json:"id"`
	Type     string        `json:"type"`
	RunAt    string        `json:"runAt,omitempty"`
	Schedule *TaskSchedule `json:"schedule,omitempty"`
}

// Tasks is the client of the tasks module.
type Tasks struct{ scope *Scope }

// Tasks returns the tasks client (needs tasks).
func (s *Scope) Tasks() *Tasks { return &Tasks{scope: s} }

// EnsureScheduled schedules a task of a declared type unless one with this id exists (then updates
// its schedule).
func (t *Tasks) EnsureScheduled(ctx context.Context, in TasksEnsureScheduledRequest) (*ScheduledTask, error) {
	if err := t.scope.requireModule("tasks"); err != nil {
		return nil, err
	}
	var out struct {
		Task ScheduledTask `json:"task"`
	}
	if err := t.scope.call(ctx, http.MethodPost, "/v1/tasks@1/ensureScheduled", in, &out); err != nil {
		return nil, err
	}
	return &out.Task, nil
}

// RemoveIfExists removes a task of the plugin; a missing task is not an error.
func (t *Tasks) RemoveIfExists(ctx context.Context, id string) error {
	if err := t.scope.requireModule("tasks"); err != nil {
		return err
	}
	return t.scope.call(ctx, http.MethodPost, "/v1/tasks@1/removeIfExists", map[string]string{"id": id}, nil)
}

// RunSoon asks Task Manager to run a task of the plugin now. It returns the stored id.
func (t *Tasks) RunSoon(ctx context.Context, id string) (string, error) {
	if err := t.scope.requireModule("tasks"); err != nil {
		return "", err
	}
	var out struct {
		ID string `json:"id"`
	}
	if err := t.scope.call(ctx, http.MethodPost, "/v1/tasks@1/runSoon", map[string]string{"id": id}, &out); err != nil {
		return "", err
	}
	return out.ID, nil
}

// ReportEvent reports 1 EBT event of a type the manifest declares. Kibana validates data against
// the declared schema.
func (s *Scope) ReportEvent(ctx context.Context, eventType string, data any) error {
	if err := s.requireModule("telemetry"); err != nil {
		return err
	}
	return s.call(ctx, http.MethodPost, "/v1/telemetry@1/reportEvent", map[string]any{"eventType": eventType, "data": data}, nil)
}

// FeatureFlag reads a declared flag. The value is a bool, string or float64.
func (s *Scope) FeatureFlag(ctx context.Context, key string) (any, error) {
	if err := s.requireModule("featureFlags"); err != nil {
		return nil, err
	}
	var out struct {
		Value any `json:"value"`
	}
	if err := s.call(ctx, http.MethodPost, "/v1/featureFlags@1/getValue", map[string]string{"key": key}, &out); err != nil {
		return nil, err
	}
	return out.Value, nil
}

// BoolFlag reads a declared boolean flag.
func (s *Scope) BoolFlag(ctx context.Context, key string) (bool, error) {
	v, err := s.FeatureFlag(ctx, key)
	if err != nil {
		return false, err
	}
	b, ok := v.(bool)
	if !ok {
		return false, NewError(CodeInternalError, "flag %s is %T, not a boolean", key, v)
	}
	return b, nil
}

// Emit sends a declared contract event to the plugin's Kibana shell.
func (s *Scope) Emit(ctx context.Context, event string, data any) error {
	if err := s.requireModule("contract"); err != nil {
		return err
	}
	return s.call(ctx, http.MethodPost, "/v1/contract@1/emit", map[string]any{"event": event, "data": data}, nil)
}

// TaskRun is 1 attempt of a task, as a runner gets it.
type TaskRun struct {
	Task TaskInstance
}

// StateSchemaVersion is the version the task's state was stored at (0: stored before versioning, or
// the task type declares no stateSchemaVersion). A runner migrates older state to the version its
// manifest declares and returns it.
func (r *TaskRun) StateSchemaVersion() int { return r.Task.StateSchemaVersion }

// DecodeState decodes the task's state into out ({} when empty).
func (r *TaskRun) DecodeState(out any) error { return decodeObject(r.Task.State, out) }

// DecodeParams decodes the task's params into out ({} when empty).
func (r *TaskRun) DecodeParams(out any) error { return decodeObject(r.Task.Params, out) }

func decodeObject(raw json.RawMessage, out any) error {
	if len(raw) == 0 || string(raw) == "null" {
		raw = json.RawMessage("{}")
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("decode: %w", err)
	}
	return nil
}
