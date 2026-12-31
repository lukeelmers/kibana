/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

package platformsdk

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"sync"
	"time"
)

var levelRank = map[string]int{"trace": 0, "debug": 1, "info": 2, "warn": 3, "error": 4, "fatal": 5}

// maxPendingRecords bounds records kept for the host while no callback is running.
const maxPendingRecords = 1000

// logSink writes log records. Every record goes to stdout as a `{"type":"log",...}` line (what
// Kibana reads for child_process placement). When shipToHost is set (url placement, nobody reads
// stdout) records are also queued and sent with logging_v1_write while a callback scope is open,
// because there is no unscoped host call.
type logSink struct {
	mu         sync.Mutex
	out        io.Writer
	level      string
	shipToHost bool
	pending    []LogRecord
	dropped    int
}

func newLogSink(out io.Writer, shipToHost bool) *logSink {
	return &logSink{out: out, level: "info", shipToHost: shipToHost}
}

func (s *logSink) setLevel(level string) {
	if _, ok := levelRank[level]; ok {
		s.mu.Lock()
		s.level = level
		s.mu.Unlock()
	}
}

func (s *logSink) enabled(level string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return levelRank[level] >= levelRank[s.level]
}

func (s *logSink) write(record LogRecord) {
	line := struct {
		Type string `json:"type"`
		LogRecord
	}{Type: "log", LogRecord: record}
	payload, err := json.Marshal(line)
	if err != nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, _ = s.out.Write(append(payload, '\n'))
	if s.shipToHost {
		if len(s.pending) >= maxPendingRecords {
			s.dropped++
			return
		}
		s.pending = append(s.pending, record)
	}
}

// writeLine writes a raw protocol line (the readiness line) to stdout.
func (s *logSink) writeLine(v any) {
	payload, err := json.Marshal(v)
	if err != nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, _ = s.out.Write(append(payload, '\n'))
}

func (s *logSink) takePending() []LogRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	records := s.pending
	s.pending = nil
	if s.dropped > 0 {
		records = append(records, LogRecord{
			Timestamp: timestamp(),
			Level:     "warn",
			Message:   fmt.Sprintf("dropped %d log records while no scope was open", s.dropped),
		})
		s.dropped = 0
	}
	return records
}

// flush sends queued records through the given scope. Failures are reported on stdout only.
func (s *logSink) flush(ctx context.Context, scope *Scope) {
	if !s.shipToHost {
		return
	}
	records := s.takePending()
	if len(records) == 0 {
		return
	}
	if err := scope.writeLogs(ctx, records); err != nil {
		s.mu.Lock()
		defer s.mu.Unlock()
		payload, _ := json.Marshal(map[string]any{
			"type": "log", "@timestamp": timestamp(), "level": "warn",
			"message": fmt.Sprintf("could not ship %d log records to Kibana: %v", len(records), err),
		})
		_, _ = s.out.Write(append(payload, '\n'))
	}
}

// Logger is a structured logger. Records end up under the plugin's logger in Kibana.
type Logger struct {
	sink    *logSink
	name    string
	scopeID string
}

// Get returns a child logger; segments are dot separated below the plugin's logger.
func (l *Logger) Get(name string) *Logger {
	child := *l
	if child.name == "" {
		child.name = name
	} else {
		child.name += "." + name
	}
	return &child
}

func (l *Logger) log(level, message string, meta map[string]any) {
	if l == nil || l.sink == nil || !l.sink.enabled(level) {
		return
	}
	l.sink.write(LogRecord{
		Timestamp: timestamp(),
		Level:     level,
		Message:   message,
		Logger:    l.name,
		Meta:      meta,
		ScopeID:   l.scopeID,
	})
}

func (l *Logger) Debug(message string, meta ...map[string]any) { l.log("debug", message, first(meta)) }
func (l *Logger) Info(message string, meta ...map[string]any)  { l.log("info", message, first(meta)) }
func (l *Logger) Warn(message string, meta ...map[string]any)  { l.log("warn", message, first(meta)) }
func (l *Logger) Error(message string, meta ...map[string]any) { l.log("error", message, first(meta)) }

func first(meta []map[string]any) map[string]any {
	if len(meta) > 0 {
		return meta[0]
	}
	return nil
}

// timestamp is an ISO 8601 UTC time with milliseconds, like Date.prototype.toISOString.
func timestamp() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z") }
