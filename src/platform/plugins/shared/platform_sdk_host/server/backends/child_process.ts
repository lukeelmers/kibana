/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { spawn, type ChildProcess } from 'child_process';
import Readline from 'readline';
import {
  LOG_LEVELS,
  PlatformSdkError,
  SDK_ENV,
  type HttpRoutesInvokeRequest,
  type HttpRoutesInvokeResponse,
  type LogRecord,
  type ReadyLine,
} from '@kbn/platform-sdk';
import { PROCESS_BOOTSTRAP_PATH } from '@kbn/platform-sdk-node';
import { PluginHttpClient } from './plugin_http_client';
import { Readiness, type BackendContext, type PluginBackend } from './types';
import { connectAndInit } from './url';

const MIN_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 30_000;
/** A process that stayed up this long resets the restart counter. */
const STABLE_AFTER_MS = 60_000;
const KILL_TIMEOUT_MS = 5000;

export interface ChildProcessOptions {
  /** Absolute path of the plugin's process entry. */
  entry: string;
  /** Host API base URL handed to the child via `KBN_SDK_HOST_URL`. */
  hostUrl: () => string;
  startupTimeoutMs: number;
  maxRestarts: number;
  /** Defaults to `process.execPath`. */
  execPath?: string;
  /** Defaults to the SDK bootstrap (sets up Node like Kibana does, then requires the entry). */
  bootstrapPath?: string;
}

/**
 * `child_process` placement. Kibana spawns `node <bootstrap> <entry>`, waits for the readiness line,
 * checks health and the manifest, sends init, and supervises the process:
 * - restarts it with exponential backoff when it exits unexpectedly,
 * - re-logs its stdout JSON lines through Kibana's logger and captures stderr,
 * - stops it with SIGTERM (then SIGKILL) when Kibana stops,
 * - the child exits on its own when its stdin closes, so it does not outlive a crashed Kibana.
 */
export class ChildProcessBackend implements PluginBackend {
  public readonly placement = 'child_process' as const;
  private readonly readiness = new Readiness();
  private child?: ChildProcess;
  private client?: PluginHttpClient;
  private stopping = false;
  private consecutiveFailures = 0;
  private restartTimer?: NodeJS.Timeout;
  private startedAt = 0;

  constructor(private readonly context: BackendContext, private readonly options: ChildProcessOptions) {}

  /** OS process id of the current child, for diagnostics and tests. */
  public get pid() {
    return this.child?.pid;
  }

  start() {
    this.stopping = false;
    this.spawnChild();
  }

  private spawnChild() {
    this.readiness.set('starting');
    this.client = undefined;
    const { logger } = this.context;

    // NODE_OPTIONS from Kibana's own process (e.g. --inspect) must not leak into the child.
    const { NODE_OPTIONS, ...env } = process.env;
    const child = spawn(
      this.options.execPath ?? process.execPath,
      [this.options.bootstrapPath ?? PROCESS_BOOTSTRAP_PATH, this.options.entry],
      {
        env: {
          ...env,
          [SDK_ENV.secret]: this.context.secret,
          [SDK_ENV.hostUrl]: this.options.hostUrl(),
          [SDK_ENV.listenHost]: '127.0.0.1',
          [SDK_ENV.listenPort]: '0',
          [SDK_ENV.parentWatch]: 'stdin',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );
    this.child = child;
    this.startedAt = Date.now();
    logger.info(`started plugin process (pid ${child.pid})`);

    let settled = false;
    const startupTimer = setTimeout(() => {
      fail(new Error(`no readiness line within ${this.options.startupTimeoutMs} ms`));
    }, this.options.startupTimeoutMs);

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(startupTimer);
      logger.error(`plugin process failed to start: ${error.message}`);
      if (error instanceof PlatformSdkError && error.code === 'incompatible') {
        // Restarting the same build will not help.
        this.consecutiveFailures = this.options.maxRestarts;
      }
      child.kill('SIGKILL');
    };

    Readline.createInterface({ input: child.stdout! }).on('line', (line) => {
      const message = parseLine(line);
      if (!message) {
        logger.info(line);
      } else if (message.type === 'ready' && !settled) {
        const port = (message as ReadyLine).port;
        const client = new PluginHttpClient(`http://127.0.0.1:${port}`);
        connectAndInit(client, this.context).then(
          () => {
            if (settled) return;
            settled = true;
            clearTimeout(startupTimer);
            this.client = client;
            this.readiness.set('ready');
            logger.info(`plugin process ready (pid ${child.pid}, port ${port})`);
          },
          (error) => fail(error)
        );
      } else if (message.type === 'log') {
        this.context.relog(message as unknown as LogRecord);
      } else {
        logger.info(line);
      }
    });
    Readline.createInterface({ input: child.stderr! }).on('line', (line) => {
      logger.warn(`[stderr] ${line}`);
    });
    // Writing to a dead child's stdin raises EPIPE; nothing to do about it.
    child.stdin?.on('error', () => {});

    child.on('exit', (code, signal) => {
      clearTimeout(startupTimer);
      settled = true;
      if (this.child === child) {
        this.child = undefined;
        this.client = undefined;
      }
      if (this.stopping) {
        logger.info(`plugin process exited (pid ${child.pid})`);
        return;
      }
      if (Date.now() - this.startedAt > STABLE_AFTER_MS) {
        this.consecutiveFailures = 0;
      }
      this.consecutiveFailures++;
      if (this.consecutiveFailures > this.options.maxRestarts) {
        logger.error(
          `plugin process exited (code ${code}, signal ${signal}); giving up after ` +
            `${this.options.maxRestarts} restarts`
        );
        this.readiness.set('failed', 'too many restarts');
        return;
      }
      const delay = Math.min(MIN_BACKOFF_MS * 2 ** (this.consecutiveFailures - 1), MAX_BACKOFF_MS);
      logger.warn(
        `plugin process exited (pid ${child.pid}, code ${code}, signal ${signal}); restarting in ${delay} ms`
      );
      this.readiness.set('starting');
      this.restartTimer = setTimeout(() => this.spawnChild(), delay);
    });
    child.on('error', (error) => {
      logger.error(`could not spawn plugin process: ${error.message}`);
    });
  }

  whenReady(timeoutMs: number) {
    return this.readiness.wait(timeoutMs);
  }

  async invokeRoute(
    request: HttpRoutesInvokeRequest,
    token: string,
    signal: AbortSignal
  ): Promise<HttpRoutesInvokeResponse> {
    if (!this.client) {
      throw new PlatformSdkError('unavailable', 'plugin process is not ready');
    }
    return this.client.call('http_routes_v1_invoke', request, { token, signal });
  }

  async stop() {
    this.stopping = true;
    clearTimeout(this.restartTimer);
    this.readiness.set('stopped', 'Kibana is stopping');
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_TIMEOUT_MS);
      child.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }
}

function parseLine(line: string): { type?: string } | undefined {
  if (!line.startsWith('{')) return undefined;
  try {
    const parsed = JSON.parse(line);
    if (parsed?.type === 'log' && !LOG_LEVELS.includes(parsed.level)) {
      return undefined;
    }
    return parsed;
  } catch {
    return undefined;
  }
}
