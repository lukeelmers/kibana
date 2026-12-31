/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { LOG_LEVELS, type LogLevel, type LogRecord, type Logger } from '@kbn/platform-sdk';

/** Receives finished log records. */
export type LogSink = (record: LogRecord) => void;

/** Writes `{"type":"log", ...record}` JSON lines to stdout. The host re-logs them. */
export const stdoutLogSink: LogSink = (record) => {
  process.stdout.write(JSON.stringify({ type: 'log', ...record }) + '\n');
};

export interface CreateLoggerOptions {
  sink: LogSink;
  /** Minimum level. Defaults to `info`. Can be changed later with `setLevel`. */
  level?: LogLevel;
  context?: string;
  scopeId?: string;
}

export interface JsonLogger extends Logger {
  setLevel(level: LogLevel): void;
  withScope(scopeId: string): Logger;
}

function toMessage(message: string | Error, meta?: Record<string, unknown>) {
  if (message instanceof Error) {
    return {
      message: message.message,
      meta: {
        ...meta,
        error: { name: message.name, message: message.message, stack: message.stack },
      },
    };
  }
  return { message, meta };
}

/** Creates the plugin-side logger: structured records, synchronous, never waits for the host. */
export function createJsonLogger({
  sink,
  level = 'info',
  context = '',
  scopeId,
}: CreateLoggerOptions): JsonLogger {
  const state = { level };

  const build = (ctx: string, scope?: string): JsonLogger => {
    const write = (
      recordLevel: LogLevel,
      message: string | Error,
      meta?: Record<string, unknown>
    ) => {
      if (LOG_LEVELS.indexOf(recordLevel) < LOG_LEVELS.indexOf(state.level)) {
        return;
      }
      const formatted = toMessage(message, meta);
      sink({
        '@timestamp': new Date().toISOString(),
        level: recordLevel,
        message: formatted.message,
        ...(ctx ? { logger: ctx } : {}),
        ...(formatted.meta && Object.keys(formatted.meta).length > 0
          ? { meta: formatted.meta }
          : {}),
        ...(scope ? { scopeId: scope } : {}),
      });
    };
    return {
      trace: (message, meta) => write('trace', message, meta),
      debug: (message, meta) => write('debug', message, meta),
      info: (message, meta) => write('info', message, meta),
      warn: (message, meta) => write('warn', message, meta),
      error: (message, meta) => write('error', message, meta),
      fatal: (message, meta) => write('fatal', message, meta),
      get: (...parts) => build([ctx, ...parts].filter(Boolean).join('.'), scope),
      setLevel: (next) => {
        state.level = next;
      },
      withScope: (id) => build(ctx, id),
    };
  };

  return build(context, scopeId);
}
