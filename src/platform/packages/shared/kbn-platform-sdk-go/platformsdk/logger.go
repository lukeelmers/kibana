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
	"fmt"
	"io"
	"sync"
	"time"
)

var levelRank = map[string]int{"trace": 0, "debug": 1, "info": 2, "warn": 3, "error": 4, "fatal": 5}

const (
	// maxPendingRecords bounds records logged outside any scope while waiting for one (oldest dropped).
	maxPendingRecords = 1000
	// maxScopeRecords bounds the records 1 scope keeps for the host.
	maxScopeRecords = 1000
	// maxRecordsPerWrite is logging_v1_write's maxItems.
	maxRecordsPerWrite = 1000
)

// Log transports. Kibana reads stdout when it spawned the process (child_process, `command`); for
// url placement and remotes records travel with logging_v1_write inside a scope.
const (
	transportUndecided = iota
	transportStdout
	transportHost
)

// logSink routes log records by transport. In host transport, records of a scope are buffered in
// that scope and sent when its callback ends; records logged outside any scope wait in a bounded
// queue and go with the next scope. A record logged by the setup logger is kept for a scope of the
// Kibana whose init ran setup (by instance id), so it lands in that Kibana's log. Records are also
// mirrored to errOut for the operator.
type logSink struct {
	mu        sync.Mutex
	out       io.Writer // stdout: readiness line, and log lines in stdout transport
	errOut    io.Writer // operator copy in host transport (stderr)
	transport int
	fixed     bool              // set by KBN_SDK_LOG_TRANSPORT; init does not change it
	levels    map[string]string // per Kibana instance
	pending   []pendingRecord
	dropped   int
}

// pendingRecord is a record logged outside a scope. instanceID "" goes with any Kibana's next scope.
type pendingRecord struct {
	record     LogRecord
	instanceID string
}

func newLogSink(out, errOut io.Writer, transport string) *logSink {
	s := &logSink{out: out, errOut: errOut, levels: map[string]string{}}
	switch transport {
	case "stdout":
		s.transport, s.fixed = transportStdout, true
	case "":
	default:
		s.transport, s.fixed = transportHost, true
	}
	return s
}

// applyInit records an init's log level and stdoutCaptured. Host transport wins as soon as 1
// Kibana does not read stdout.
func (s *logSink) applyInit(instanceID, level string, stdoutCaptured bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := levelRank[level]; ok {
		s.levels[instanceID] = level
	}
	if s.fixed || s.transport == transportHost {
		return
	}
	if !stdoutCaptured {
		s.transport = transportHost
		return
	}
	s.transport = transportStdout
	for _, p := range s.pending { // records from before the first init
		s.writeStdoutLocked(p.record)
	}
	s.pending = nil
}

// enabled: with several Kibanas, log at the most verbose level any of them asked for.
func (s *logSink) enabled(level string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	lowest := levelRank["info"]
	if len(s.levels) > 0 {
		lowest = levelRank["fatal"]
		for _, l := range s.levels {
			lowest = min(lowest, levelRank[l])
		}
	}
	return levelRank[level] >= lowest
}

func (s *logSink) writeStdoutLocked(record LogRecord) {
	line := struct {
		Type string `json:"type"`
		LogRecord
	}{Type: "log", LogRecord: record}
	if payload, err := encodeJSON(line); err == nil {
		_, _ = s.out.Write(append(payload, '\n'))
	}
}

// write handles 1 record. scope is nil outside a callback; instanceID ties an out-of-scope record to
// 1 Kibana ("" for any).
func (s *logSink) write(record LogRecord, scope *scopeLogs, instanceID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.transport == transportStdout {
		s.writeStdoutLocked(record)
		return
	}
	if s.errOut != nil {
		if payload, err := encodeJSON(record); err == nil {
			_, _ = s.errOut.Write(append(payload, '\n'))
		}
	}
	if scope != nil && scope.add(record) {
		return
	}
	if len(s.pending) >= maxPendingRecords {
		s.pending = s.pending[1:]
		s.dropped++
	}
	s.pending = append(s.pending, pendingRecord{record: record, instanceID: instanceID})
}

// writeLine writes a raw protocol line (the readiness line) to stdout.
func (s *logSink) writeLine(v any) {
	payload, err := encodeJSON(v)
	if err != nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, _ = s.out.Write(append(payload, '\n'))
}

func (s *logSink) shipping() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.transport == transportHost
}

// takePending removes and returns the queued records a scope of instanceID may ship: its own and
// those for any Kibana.
func (s *logSink) takePending(instanceID string) []LogRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	var records []LogRecord
	kept := s.pending[:0]
	for _, p := range s.pending {
		if p.instanceID == "" || p.instanceID == instanceID {
			records = append(records, p.record)
		} else {
			kept = append(kept, p)
		}
	}
	s.pending = kept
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

// flush sends the scope's records, then the out-of-scope queue, through the scope. Called before
// the callback returns, while the token is valid. Failures go to errOut only.
func (s *logSink) flush(ctx context.Context, scope *Scope) {
	if !s.shipping() {
		return
	}
	records := append(scope.logs.take(), s.takePending(scope.InstanceID)...)
	for len(records) > 0 {
		n := min(len(records), maxRecordsPerWrite)
		if err := scope.writeLogs(ctx, records[:n]); err != nil {
			s.mu.Lock()
			if s.errOut != nil {
				fmt.Fprintf(s.errOut, "could not ship %d log records to Kibana: %v\n", len(records), err)
			}
			s.mu.Unlock()
			return
		}
		records = records[n:]
	}
}

// scopeLogs buffers the records of 1 scope (host transport).
type scopeLogs struct {
	mu      sync.Mutex
	records []LogRecord
	closed  bool
}

// add keeps the record unless the scope ended or is full; false sends it to the global queue.
func (l *scopeLogs) add(r LogRecord) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed || len(l.records) >= maxScopeRecords {
		return false
	}
	l.records = append(l.records, r)
	return true
}

func (l *scopeLogs) take() []LogRecord {
	l.mu.Lock()
	defer l.mu.Unlock()
	records := l.records
	l.records = nil
	l.closed = true // later records (a handler still running after a timeout) use the global queue
	return records
}

// Logger is a structured logger. Records end up under the plugin's logger in Kibana.
type Logger struct {
	sink       *logSink
	name       string
	scopeID    string
	scope      *scopeLogs
	instanceID string // out-of-scope records go to this Kibana's next scope ("" for any)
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
	}, l.scope, l.instanceID)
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
