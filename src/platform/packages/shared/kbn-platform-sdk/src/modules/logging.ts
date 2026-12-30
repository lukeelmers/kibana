/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * logging@1
 *
 * A local library in the plugin process. Records leave the process in 1 of 2 ways:
 * - as JSON lines on stdout (child_process placement; the host re-logs them), or
 * - through the `logging_v1_write` host call (url placement).
 * The logger methods are synchronous because they never wait for the host.
 */

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export const LOG_LEVELS: readonly LogLevel[] = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];

/** A log record on the wire (stdout line or `logging_v1_write` body). */
export interface LogRecord {
  /** ISO 8601 timestamp. */
  '@timestamp': string;
  level: LogLevel;
  message: string;
  /** Logger context below the plugin, e.g. `routes.simulate`. Empty for the root logger. */
  logger?: string;
  /** JSON metadata. Must not contain secrets. */
  meta?: Record<string, unknown>;
  /** Set when the record was produced while serving a scope. */
  scopeId?: string;
}

export interface Logger {
  trace(message: string, meta?: Record<string, unknown>): void;
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string | Error, meta?: Record<string, unknown>): void;
  error(message: string | Error, meta?: Record<string, unknown>): void;
  fatal(message: string | Error, meta?: Record<string, unknown>): void;
  /** Returns a child logger. Contexts are joined with `.`. */
  get(...contextParts: string[]): Logger;
}

/** Body of `POST /v1/logging@1/write`. */
export interface LoggingWriteRequest {
  records: LogRecord[];
}

export interface LoggingWriteResponse {
  accepted: number;
}
