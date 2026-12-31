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
	"errors"
	"fmt"
	"net/http"
)

// savedObjects.client (host.openapi.yaml). Outcomes of saved objects (not found, conflict, refused
// by the security extension) are data on the wire; this client returns them as *SavedObjectsError
// so callers use errors.As. SDK failures stay *Error.

type SavedObjectReference struct {
	Type string `json:"type"`
	ID   string `json:"id"`
	Name string `json:"name"`
}

type SavedObject struct {
	ID                   string                 `json:"id"`
	Type                 string                 `json:"type"`
	Attributes           json.RawMessage        `json:"attributes"`
	References           []SavedObjectReference `json:"references"`
	Version              string                 `json:"version,omitempty"`
	Namespaces           []string               `json:"namespaces,omitempty"`
	CreatedAt            string                 `json:"created_at,omitempty"`
	UpdatedAt            string                 `json:"updated_at,omitempty"`
	CreatedBy            string                 `json:"created_by,omitempty"`
	UpdatedBy            string                 `json:"updated_by,omitempty"`
	Managed              bool                   `json:"managed,omitempty"`
	CoreMigrationVersion string                 `json:"coreMigrationVersion,omitempty"`
	TypeMigrationVersion string                 `json:"typeMigrationVersion,omitempty"`
	Error                *SavedObjectsError     `json:"error,omitempty"` // bulk results only
	Score                float64                `json:"score,omitempty"` // find only
	Sort                 []any                  `json:"sort,omitempty"`  // find only
}

// DecodeAttributes decodes the attributes into out.
func (o *SavedObject) DecodeAttributes(out any) error { return json.Unmarshal(o.Attributes, out) }

// SavedObjectsError is a saved objects outcome that is not a success. Switch on Code (notFound,
// conflict, forbidden, badRequest, ...); messages are core's and may change.
type SavedObjectsError struct {
	Code       string `json:"code"`
	StatusCode int    `json:"statusCode"`
	Reason     string `json:"error"`
	Message    string `json:"message"`
}

func (e *SavedObjectsError) Error() string {
	return fmt.Sprintf("saved objects %s (%d): %s", e.Code, e.StatusCode, e.Message)
}

// IsSavedObjectsCode reports whether err is a saved objects outcome with the given code.
func IsSavedObjectsCode(err error, code string) bool {
	var e *SavedObjectsError
	return errors.As(err, &e) && e.Code == code
}

type SavedObjectsBulkResult struct {
	SavedObjects []SavedObject `json:"saved_objects"`
}

type SavedObjectsFindResult struct {
	SavedObjects []SavedObject `json:"saved_objects"`
	Total        int           `json:"total"`
	Page         int           `json:"page"`
	PerPage      int           `json:"per_page"`
	PitID        string        `json:"pit_id,omitempty"`
}

type SavedObjectsCreate struct {
	As                string                 `json:"as"`
	Type              string                 `json:"type"`
	Attributes        any                    `json:"attributes"`
	ID                string                 `json:"id,omitempty"`
	Overwrite         bool                   `json:"overwrite,omitempty"`
	Version           string                 `json:"version,omitempty"`
	References        []SavedObjectReference `json:"references,omitempty"`
	Namespace         string                 `json:"namespace,omitempty"`
	InitialNamespaces []string               `json:"initialNamespaces,omitempty"`
	Refresh           any                    `json:"refresh,omitempty"` // true, false or "wait_for"
}

type SavedObjectsUpdate struct {
	As              string                 `json:"as"`
	Type            string                 `json:"type"`
	ID              string                 `json:"id"`
	Attributes      any                    `json:"attributes"`
	Version         string                 `json:"version,omitempty"`
	References      []SavedObjectReference `json:"references,omitempty"`
	MergeAttributes *bool                  `json:"mergeAttributes,omitempty"`
	Upsert          any                    `json:"upsert,omitempty"`
	Namespace       string                 `json:"namespace,omitempty"`
	Refresh         any                    `json:"refresh,omitempty"`
}

type SavedObjectsFind struct {
	As                    string   `json:"as"`
	Type                  any      `json:"type"` // a string or a list of strings
	Page                  int      `json:"page,omitempty"`
	PerPage               int      `json:"perPage,omitempty"`
	SortField             string   `json:"sortField,omitempty"`
	SortOrder             string   `json:"sortOrder,omitempty"`
	Fields                []string `json:"fields,omitempty"`
	Search                string   `json:"search,omitempty"`
	SearchFields          []string `json:"searchFields,omitempty"`
	DefaultSearchOperator string   `json:"defaultSearchOperator,omitempty"`
	Filter                string   `json:"filter,omitempty"` // KQL with <type>.attributes.<field>
	HasReference          any      `json:"hasReference,omitempty"`
	Namespaces            []string `json:"namespaces,omitempty"`
	Pit                   *struct {
		ID        string `json:"id"`
		KeepAlive string `json:"keepAlive,omitempty"`
	} `json:"pit,omitempty"`
	SearchAfter []any `json:"searchAfter,omitempty"`
}

type SavedObjectsObjectRef struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

// SavedObjects is a savedObjects.client for 1 actor.
type SavedObjects struct {
	scope *Scope
	as    string
}

// SavedObjects returns the client as the current user (request scopes only).
func (s *Scope) SavedObjects() *SavedObjects { return &SavedObjects{scope: s, as: "currentUser"} }

// InternalSavedObjects returns the internal repository for the plugin's own types (needs the
// savedObjects.internalUser permission; any scope).
func (s *Scope) InternalSavedObjects() *SavedObjects {
	return &SavedObjects{scope: s, as: "internalUser"}
}

func soCall[T any](ctx context.Context, c *SavedObjects, op string, in any) (*T, error) {
	if err := c.scope.requireModule("savedObjects.client"); err != nil {
		return nil, err
	}
	var outcome struct {
		Result *T                 `json:"result"`
		Error  *SavedObjectsError `json:"error"`
	}
	if err := c.scope.call(ctx, http.MethodPost, "/v1/savedObjects.client@1/"+op, in, &outcome); err != nil {
		return nil, err
	}
	if outcome.Error != nil {
		return nil, outcome.Error
	}
	if outcome.Result == nil {
		return nil, NewError(CodeInternalError, "savedObjects %s: neither result nor error", op)
	}
	return outcome.Result, nil
}

func (c *SavedObjects) Get(ctx context.Context, soType, id string) (*SavedObject, error) {
	return soCall[SavedObject](ctx, c, "get", map[string]any{"as": c.as, "type": soType, "id": id})
}

func (c *SavedObjects) BulkGet(ctx context.Context, objects []SavedObjectsObjectRef) (*SavedObjectsBulkResult, error) {
	return soCall[SavedObjectsBulkResult](ctx, c, "bulkGet", map[string]any{"as": c.as, "objects": objects})
}

func (c *SavedObjects) Create(ctx context.Context, in SavedObjectsCreate) (*SavedObject, error) {
	in.As = c.as
	return soCall[SavedObject](ctx, c, "create", in)
}

// BulkCreate creates several objects; each item is a SavedObjectsCreate without As/Namespace.
func (c *SavedObjects) BulkCreate(ctx context.Context, objects []map[string]any, overwrite bool) (*SavedObjectsBulkResult, error) {
	return soCall[SavedObjectsBulkResult](ctx, c, "bulkCreate", map[string]any{"as": c.as, "objects": objects, "overwrite": overwrite})
}

func (c *SavedObjects) Update(ctx context.Context, in SavedObjectsUpdate) (*SavedObject, error) {
	in.As = c.as
	return soCall[SavedObject](ctx, c, "update", in)
}

func (c *SavedObjects) BulkUpdate(ctx context.Context, objects []map[string]any) (*SavedObjectsBulkResult, error) {
	return soCall[SavedObjectsBulkResult](ctx, c, "bulkUpdate", map[string]any{"as": c.as, "objects": objects})
}

func (c *SavedObjects) Delete(ctx context.Context, soType, id string) error {
	_, err := soCall[struct{}](ctx, c, "delete", map[string]any{"as": c.as, "type": soType, "id": id})
	return err
}

type SavedObjectsBulkDeleteStatus struct {
	ID      string             `json:"id"`
	Type    string             `json:"type"`
	Success bool               `json:"success"`
	Error   *SavedObjectsError `json:"error,omitempty"`
}

func (c *SavedObjects) BulkDelete(ctx context.Context, objects []SavedObjectsObjectRef) ([]SavedObjectsBulkDeleteStatus, error) {
	out, err := soCall[struct {
		Statuses []SavedObjectsBulkDeleteStatus `json:"statuses"`
	}](ctx, c, "bulkDelete", map[string]any{"as": c.as, "objects": objects})
	if err != nil {
		return nil, err
	}
	return out.Statuses, nil
}

func (c *SavedObjects) Find(ctx context.Context, in SavedObjectsFind) (*SavedObjectsFindResult, error) {
	in.As = c.as
	return soCall[SavedObjectsFindResult](ctx, c, "find", in)
}

// OpenPointInTime opens a point in time for the given types and returns its id.
func (c *SavedObjects) OpenPointInTime(ctx context.Context, types []string, keepAlive string) (string, error) {
	in := map[string]any{"as": c.as, "type": types}
	if keepAlive != "" {
		in["keepAlive"] = keepAlive
	}
	out, err := soCall[struct {
		ID string `json:"id"`
	}](ctx, c, "openPointInTime", in)
	if err != nil {
		return "", err
	}
	return out.ID, nil
}

func (c *SavedObjects) ClosePointInTime(ctx context.Context, id string) (bool, error) {
	out, err := soCall[struct {
		Succeeded bool `json:"succeeded"`
	}](ctx, c, "closePointInTime", map[string]any{"as": c.as, "id": id})
	if err != nil {
		return false, err
	}
	return out.Succeeded, nil
}
