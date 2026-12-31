/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/elastic/kibana/src/platform/packages/shared/kbn-platform-sdk-go/platformsdk"
)

const noteType = "go-notes-note"

// config is the remote's `config` from kibana.yml. Kibana passes it through unvalidated.
type config struct {
	ArchiveInterval string `json:"archiveInterval"` // task schedule, Task Manager syntax
	StaleAfter      string `json:"staleAfter"`      // Go duration: notes not updated for this long are archived
	ArchiveSlowMs   int    `json:"archiveSlowMs"`   // test hook: pause before writing (kill -9 checks)
}

type notesPlugin struct {
	cfg        config
	staleAfter time.Duration
}

func (p *notesPlugin) setup(ctx platformsdk.SetupContext) error {
	p.cfg = config{ArchiveInterval: "1h", StaleAfter: "720h"}
	if len(ctx.Config) > 0 && string(ctx.Config) != "null" {
		if err := json.Unmarshal(ctx.Config, &p.cfg); err != nil {
			return fmt.Errorf("config: %w", err)
		}
	}
	d, err := time.ParseDuration(p.cfg.StaleAfter)
	if err != nil || d <= 0 {
		return fmt.Errorf("config.staleAfter %q is not a positive duration", p.cfg.StaleAfter)
	}
	p.staleAfter = d
	ctx.Log.Info("notes plugin set up", map[string]any{"archiveInterval": p.cfg.ArchiveInterval, "staleAfter": d.String()})
	return nil
}

// note is the saved object's attributes (model version 2).
type note struct {
	Title    string `json:"title"`
	Body     string `json:"body,omitempty"`
	Pinned   bool   `json:"pinned"`
	Archived bool   `json:"archived"`
}

type noteView struct {
	ID string `json:"id"`
	note
	CreatedAt string `json:"createdAt,omitempty"`
	UpdatedAt string `json:"updatedAt,omitempty"`
	Version   string `json:"version,omitempty"`
}

func view(o *platformsdk.SavedObject) (noteView, error) {
	v := noteView{ID: o.ID, CreatedAt: o.CreatedAt, UpdatedAt: o.UpdatedAt, Version: o.Version}
	err := o.DecodeAttributes(&v.note)
	return v, err
}

// The body is already validated by Kibana (hostValidation), so only decoding is left.

func (p *notesPlugin) create(ctx context.Context, req *platformsdk.Request, scope *platformsdk.Scope) (*platformsdk.Response, error) {
	var in note
	if err := req.DecodeBody(&in); err != nil {
		return nil, err
	}
	in.Archived = false
	obj, err := scope.SavedObjects().Create(ctx, platformsdk.SavedObjectsCreate{Type: noteType, Attributes: in, Refresh: "wait_for"})
	if err != nil {
		return failure(err)
	}
	scope.Log.Debug("note created", map[string]any{"id": obj.ID})
	v, err := view(obj)
	if err != nil {
		return nil, err
	}
	return platformsdk.OK(v), nil
}

func (p *notesPlugin) list(ctx context.Context, req *platformsdk.Request, scope *platformsdk.Scope) (*platformsdk.Response, error) {
	page := 1
	if s := req.Query.Get("page"); s != "" {
		page, _ = strconv.Atoi(s) // the route schema allows only 1..9999
	}
	find := platformsdk.SavedObjectsFind{
		Type: noteType, Page: page, PerPage: 20, SortField: "updated_at", SortOrder: "desc",
		Filter: noteType + ".attributes.archived: " + strconv.FormatBool(req.Query.Get("archived") == "true"),
	}
	if s := strings.TrimSpace(req.Query.Get("search")); s != "" {
		find.Search = s
		find.SearchFields = []string{"title", "body"}
	}
	res, err := scope.SavedObjects().Find(ctx, find)
	if err != nil {
		return failure(err)
	}
	notes := make([]noteView, 0, len(res.SavedObjects))
	for i := range res.SavedObjects {
		v, err := view(&res.SavedObjects[i])
		if err != nil {
			return nil, err
		}
		notes = append(notes, v)
	}
	return platformsdk.OK(map[string]any{"notes": notes, "total": res.Total, "page": res.Page}), nil
}

func (p *notesPlugin) get(ctx context.Context, req *platformsdk.Request, scope *platformsdk.Scope) (*platformsdk.Response, error) {
	obj, err := scope.SavedObjects().Get(ctx, noteType, req.Params["id"])
	if err != nil {
		return failure(err)
	}
	v, err := view(obj)
	if err != nil {
		return nil, err
	}
	return platformsdk.OK(v), nil
}

func (p *notesPlugin) update(ctx context.Context, req *platformsdk.Request, scope *platformsdk.Scope) (*platformsdk.Response, error) {
	// Only the fields present in the body change (partial update).
	var changes map[string]any
	if err := req.DecodeBody(&changes); err != nil {
		return nil, err
	}
	if len(changes) == 0 {
		return platformsdk.BadRequest("[request body]: give at least 1 field to change"), nil
	}
	id := req.Params["id"]
	if _, err := scope.SavedObjects().Update(ctx, platformsdk.SavedObjectsUpdate{Type: noteType, ID: id, Attributes: changes, Refresh: "wait_for"}); err != nil {
		return failure(err)
	}
	// update returns only the changed attributes; read the whole note back.
	return p.get(ctx, req, scope)
}

func (p *notesPlugin) remove(ctx context.Context, req *platformsdk.Request, scope *platformsdk.Scope) (*platformsdk.Response, error) {
	if err := scope.SavedObjects().Delete(ctx, noteType, req.Params["id"]); err != nil {
		return failure(err)
	}
	return platformsdk.OK(map[string]any{"deleted": true}), nil
}

func (p *notesPlugin) runArchive(ctx context.Context, _ *platformsdk.Request, scope *platformsdk.Scope) (*platformsdk.Response, error) {
	id, err := scope.Tasks().RunSoon(ctx, archiveTaskID)
	if err != nil {
		return failure(err)
	}
	return platformsdk.OK(map[string]any{"id": id}), nil
}

// failure turns saved objects outcomes into the same HTTP answer Kibana's own routes give, and
// passes rate limiting through as 429 with retry-after. Other host errors fail the callback (500).
func failure(err error) (*platformsdk.Response, error) {
	var soErr *platformsdk.SavedObjectsError
	if errors.As(err, &soErr) {
		return platformsdk.JSON(soErr.StatusCode, map[string]any{
			"statusCode": soErr.StatusCode, "error": soErr.Reason, "message": soErr.Message,
		}), nil
	}
	var sdkErr *platformsdk.Error
	if errors.As(err, &sdkErr) && sdkErr.Code == platformsdk.CodeRateLimited {
		res := platformsdk.ErrorResponse(429, sdkErr.Message, map[string]any{
			"code": "rate_limited", "retryAfterMs": sdkErr.RetryAfter.Milliseconds(),
		})
		// retry-after is on Kibana's response header allowlist: whole seconds, rounded up.
		res.Headers = platformsdk.Values{"retry-after": {strconv.Itoa(int(math.Ceil(sdkErr.RetryAfter.Seconds())))}}
		return res, nil
	}
	return nil, err
}
