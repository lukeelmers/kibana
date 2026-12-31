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
	"time"

	"github.com/elastic/kibana/src/platform/packages/shared/kbn-platform-sdk-go/platformsdk"
)

const (
	archiveTaskType = "goNotes:archive"
	archiveTaskID   = "goNotes:archive"
	archiveFlag     = "goNotes.archive.enabled"
	archiveEvent    = "go_notes_archive_run"
	archiveBatch    = 100
)

// archiveState round-trips through Task Manager between runs.
type archiveState struct {
	Runs          int    `json:"runs"`
	ArchivedTotal int    `json:"archivedTotal"`
	LastRunAt     string `json:"lastRunAt,omitempty"`
	LastArchived  int    `json:"lastArchived"`
	Skipped       int    `json:"skipped"` // runs that found the flag off
}

// start schedules the archive task. Every Kibana calls start, so it must be idempotent; ensureScheduled
// is (same id, same type).
func (p *notesPlugin) start(ctx context.Context, scope *platformsdk.Scope) error {
	task, err := scope.Tasks().EnsureScheduled(ctx, platformsdk.TasksEnsureScheduledRequest{
		ID:       archiveTaskID,
		Type:     archiveTaskType,
		Schedule: &platformsdk.TaskSchedule{Interval: p.cfg.ArchiveInterval},
		State:    archiveState{},
	})
	if err != nil {
		return err
	}
	scope.Log.Info("archive task scheduled", map[string]any{"id": task.ID, "interval": p.cfg.ArchiveInterval})
	return nil
}

// archive marks notes that were not updated for staleAfter as archived, in every space. Runs are at
// least once; archiving twice is harmless.
func (p *notesPlugin) archive(ctx context.Context, run *platformsdk.TaskRun, scope *platformsdk.Scope) (*platformsdk.TaskResult, error) {
	var state archiveState
	if err := run.DecodeState(&state); err != nil {
		return nil, err
	}
	state.Runs++
	state.LastRunAt = time.Now().UTC().Format(time.RFC3339)
	state.LastArchived = 0

	enabled, err := scope.BoolFlag(ctx, archiveFlag)
	if err != nil {
		return nil, err
	}
	if !enabled {
		state.Skipped++
		scope.Log.Info("archiving is turned off by feature flag", map[string]any{"flag": archiveFlag})
		return &platformsdk.TaskResult{State: state}, nil
	}

	cutoff := time.Now().Add(-p.staleAfter).UTC().Format(time.RFC3339)
	repo := scope.InternalSavedObjects()
	res, err := repo.Find(ctx, platformsdk.SavedObjectsFind{
		Type:       noteType,
		PerPage:    archiveBatch,
		Namespaces: []string{"*"},
		Filter:     noteType + `.attributes.archived: false and not ` + noteType + `.attributes.pinned: true and ` + noteType + `.updated_at < "` + cutoff + `"`,
	})
	if err != nil {
		return nil, err
	}
	if p.cfg.ArchiveSlowMs > 0 && len(res.SavedObjects) > 0 {
		scope.Log.Info("pausing before archiving (archiveSlowMs)", map[string]any{"ms": p.cfg.ArchiveSlowMs, "found": len(res.SavedObjects)})
		select {
		case <-time.After(time.Duration(p.cfg.ArchiveSlowMs) * time.Millisecond):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	for _, obj := range res.SavedObjects {
		namespace := ""
		if len(obj.Namespaces) > 0 && obj.Namespaces[0] != "default" {
			namespace = obj.Namespaces[0]
		}
		_, err := repo.Update(ctx, platformsdk.SavedObjectsUpdate{
			Type: noteType, ID: obj.ID, Namespace: namespace, Attributes: map[string]any{"archived": true},
		})
		if platformsdk.IsSavedObjectsCode(err, "notFound") {
			continue // deleted since the find
		}
		if err != nil {
			return nil, err
		}
		state.LastArchived++
	}
	state.ArchivedTotal += state.LastArchived

	if err := scope.ReportEvent(ctx, archiveEvent, map[string]any{"archived": state.LastArchived, "runs": state.Runs}); err != nil {
		scope.Log.Warn("telemetry event refused", map[string]any{"error": err.Error()})
	}
	scope.Log.Info("archive run finished", map[string]any{"archived": state.LastArchived, "remaining": res.Total - state.LastArchived})
	return &platformsdk.TaskResult{State: state}, nil
}
