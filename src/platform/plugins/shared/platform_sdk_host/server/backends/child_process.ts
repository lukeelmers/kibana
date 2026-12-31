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
  PROTOCOL_VERSION,
  PlatformSdkError,
  SDK_ENV,
  type PluginOperationId,
  type PluginOperationTypes,
  type ReadyLine,
} from '@kbn/platform-sdk';
import { PROCESS_BOOTSTRAP_PATH } from '@kbn/platform-sdk-node';
import { sanitizeLogText } from '../registered_plugin';
import { LOCAL_SOCKET_ERRORS, PluginHttpClient } from './plugin_http_client';
import {
  Readiness,
  runBackgroundCallback,
  type BackendContext,
  type CallOptions,
  type PluginBackend,
} from './types';
import { PROBE_TIMEOUT_MS, STOP_CALLBACK_TIMEOUT_MS, connectAndInit } from './url';

const MIN_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 30_000;
/** A process that stayed up this long resets the restart counter. */
const STABLE_AFTER_MS = 60_000;
/** SIGTERM, then SIGKILL after this long. */
const KILL_TIMEOUT_MS = 5000;
/** Delay between health checks while the process starts. */
const HEALTH_RETRY_MS = 250;
/** Consecutive failed liveness checks before the process is killed and restarted. */
const MAX_HEALTH_FAILURES = 3;
/** Longest stdout or stderr line relogged; longer lines are cut. */
const MAX_LINE_LENGTH = 16 * 1024;

/**
 * Environment variables the child inherits from Kibana. Everything else, including every Kibana
 * setting passed through the environment (passwords, service tokens, encryption keys), stays out.
 */
const INHERITED_ENV = ['PATH', 'HOME', 'TZ', 'LANG', 'NODE_ENV', 'TMPDIR', 'TMP', 'TEMP'];
/** Windows needs these to start a process at all. */
const INHERITED_ENV_WINDOWS = [
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'USERPROFILE',
];

/** Node flags the child gets when Kibana runs with them (hardening and process behaviour). */
const INHERITED_NODE_FLAGS = [
  /^--disallow-code-generation-from-strings$/,
  /^--no-warnings$/,
  /^--unhandled-rejections=\S+$/,
  /^--dns-result-order=\S+$/,
];

export interface ChildProcessOptions {
  /** Absolute path of the plugin's Node process entry. Ignored when `executable` is given. */
  entry?: string;
  /**
   * Any executable (e.g. a Go binary) instead of a Node entry. It gets the same environment,
   * readiness line, health checks, restarts and stop sequence; Node flags do not apply.
   */
  executable?: { command: string; args: string[]; cwd?: string };
  /** Largest response body read from the plugin. */
  maxResponseBytes?: number;
  /** `true` when Kibana runs from a distributable: the bootstrap skips the TypeScript hook. */
  dist: boolean;
  startupTimeoutMs: number;
  maxRestarts: number;
  /** 0 disables the liveness check. */
  healthCheckIntervalMs: number;
  /** `--max-old-space-size` of the child, in megabytes. */
  maxOldSpaceSize?: number;
  /** Defaults to `process.execPath`. */
  execPath?: string;
  /** Defaults to the SDK bootstrap (sets up Node like Kibana does, then requires the entry). */
  bootstrapPath?: string;
}

/** The environment of a plugin process: an allowlist, plus the SDK variables. */
export function buildChildEnv(secret: string, source: NodeJS.ProcessEnv = process.env) {
  const env: NodeJS.ProcessEnv = {};
  const names =
    process.platform === 'win32' ? [...INHERITED_ENV, ...INHERITED_ENV_WINDOWS] : INHERITED_ENV;
  for (const [name, value] of Object.entries(source)) {
    const upper = name.toUpperCase();
    if (value !== undefined && (names.includes(upper) || upper.startsWith('LC_'))) {
      env[name] = value;
    }
  }
  return {
    ...env,
    [SDK_ENV.secret]: secret,
    [SDK_ENV.listenHost]: '127.0.0.1',
    [SDK_ENV.listenPort]: '0',
    [SDK_ENV.parentWatch]: 'stdin',
    // Kibana reads the child's stdout and relogs `type: "log"` lines.
    [SDK_ENV.logTransport]: 'stdout',
  };
}

/** Node flags for the child: the inherited hardening flags, plus the configured heap limit. */
export function buildChildExecArgv(
  maxOldSpaceSize: number | undefined,
  kibanaFlags: string[] = [...process.execArgv, ...(process.env.NODE_OPTIONS ?? '').split(/\s+/)]
) {
  const flags = kibanaFlags.filter((flag) =>
    INHERITED_NODE_FLAGS.some((pattern) => pattern.test(flag))
  );
  return [
    ...new Set(flags),
    ...(maxOldSpaceSize !== undefined ? [`--max-old-space-size=${maxOldSpaceSize}`] : []),
  ];
}

/**
 * `child_process` placement. Kibana spawns `node <flags> <bootstrap> [--dist] <entry>` (or a
 * configured `command` with `args`, any executable) with an allowlisted environment, waits for the readiness line, checks health and the manifest, sends init
 * and start, and supervises the process:
 * - restarts it with exponential backoff when it exits or stops answering health checks,
 * - re-logs its stdout JSON lines through Kibana's logger and captures stderr,
 * - runs its stop callback, then stops it with SIGTERM (then SIGKILL) when Kibana stops,
 * - the child exits on its own when its stdin closes, so it does not outlive a crashed Kibana.
 * The child runs as the same OS user as Kibana: it is a fault, resource and API boundary, and it
 * is not a sandbox against hostile code.
 */
export class ChildProcessBackend implements PluginBackend {
  public readonly placement = 'child_process' as const;
  private readonly readiness: Readiness;
  private child?: ChildProcess;
  /**
   * Set when the current start was refused as incompatible. Respawned with its own backoff (from
   * `incompatibleRetryIntervalMs`, doubling up to 10 times that) and cap (`maxRestarts`), since a
   * matching release may be deployed. Cleared at each start, so a start that crashes gets the crash
   * backoff, cap and status instead.
   */
  private refusal?: PlatformSdkError;
  /** Consecutive starts refused as incompatible. */
  private refusedStarts = 0;
  private client?: PluginHttpClient;
  private stopping = false;
  private consecutiveFailures = 0;
  private restartTimer?: NodeJS.Timeout;
  private healthTimer?: NodeJS.Timeout;
  private startedAt = 0;

  constructor(
    private readonly context: BackendContext,
    private readonly options: ChildProcessOptions
  ) {
    this.readiness = new Readiness(context.onStateChange);
  }

  /** OS process id of the current child, for diagnostics and tests. */
  public get pid() {
    return this.child?.pid;
  }

  public get isReady() {
    return this.readiness.current === 'ready';
  }

  start() {
    this.stopping = false;
    this.spawnChild();
  }

  fail(reason: string) {
    this.stopping = true;
    this.readiness.set('failed', reason);
  }

  private spawnChild() {
    // A refused plugin stays refused (callers keep getting `incompatible`) until a start succeeds.
    if (this.readiness.current !== 'starting' && !this.readiness.error) {
      this.readiness.set('starting');
    }
    this.client = undefined;
    // Set again only if this start is refused: a start that crashes is a crash, whatever came before.
    this.refusal = undefined;
    const { logger } = this.context;

    const { executable } = this.options;
    const child = executable
      ? spawn(executable.command, executable.args, {
          env: buildChildEnv(this.context.secret),
          stdio: ['pipe', 'pipe', 'pipe'],
          ...(executable.cwd ? { cwd: executable.cwd } : {}),
        })
      : spawn(
          this.options.execPath ?? process.execPath,
          [
            ...buildChildExecArgv(this.options.maxOldSpaceSize),
            this.options.bootstrapPath ?? PROCESS_BOOTSTRAP_PATH,
            ...(this.options.dist ? ['--dist'] : []),
            this.options.entry!,
          ],
          { env: buildChildEnv(this.context.secret), stdio: ['pipe', 'pipe', 'pipe'] }
        );
    this.child = child;
    this.startedAt = Date.now();
    logger.info(`started plugin process (pid ${child.pid})`);

    let settled = false;
    const startupTimer = setTimeout(() => {
      fail(new Error(`not ready within ${this.options.startupTimeoutMs} ms`));
    }, this.options.startupTimeoutMs);

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(startupTimer);
      if (error instanceof PlatformSdkError && error.code === 'incompatible') {
        // Restarting the same build at once will not help; the exit handler retries slowly (the
        // executable may be replaced by a matching release) and logs once per distinct refusal.
        if (this.refusal?.message !== error.message) {
          logger.error(
            `plugin process is incompatible: ${error.message} (manifest loaded from ` +
              `${this.context.manifestSource}); retrying from every ` +
              `${this.context.incompatibleRetryIntervalMs} ms, backing off`
          );
        }
        this.refusal = error;
        this.readiness.set('failed', error.message, error);
      } else {
        logger.error(`plugin process failed to start: ${error.message}`);
      }
      child.kill('SIGKILL');
    };

    const onReady = (ready: ReadyLine) => {
      if (ready.pluginId !== this.context.pluginId || ready.protocol !== PROTOCOL_VERSION) {
        fail(
          new PlatformSdkError(
            'incompatible',
            `readiness line names ${ready.pluginId} protocol ${ready.protocol}, expected ` +
              `${this.context.pluginId} protocol ${PROTOCOL_VERSION}`
          )
        );
        return;
      }
      const client = new PluginHttpClient(`http://127.0.0.1:${ready.port}`, this.context.secret, {
        maxResponseBytes: this.options.maxResponseBytes,
      });
      waitForHealth(client, () => settled)
        .then(() => connectAndInit(client, this.context))
        .then(
          () => {
            if (settled) return;
            settled = true;
            clearTimeout(startupTimer);
            this.client?.destroy();
            this.client = client;
            this.refusal = undefined;
            this.refusedStarts = 0;
            this.readiness.set('ready');
            this.scheduleHealthCheck(child, client);
            logger.info(`plugin process ready (pid ${child.pid}, port ${ready.port})`);
          },
          (error) => fail(error)
        );
    };

    let sawReady = false;
    Readline.createInterface({ input: child.stdout! }).on('line', (line) => {
      const message = parseLine(line);
      if (!sawReady && isReadyLine(message)) {
        sawReady = true;
        onReady(message);
      } else if (message?.type === 'log' && this.context.relog(message)) {
        return;
      } else {
        logger.info(`[stdout] ${sanitizeLogText(line.slice(0, MAX_LINE_LENGTH))}`);
      }
    });
    Readline.createInterface({ input: child.stderr! }).on('line', (line) => {
      logger.warn(`[stderr] ${sanitizeLogText(line.slice(0, MAX_LINE_LENGTH))}`);
    });
    // Writing to a dead child's stdin raises EPIPE; nothing to do about it.
    child.stdin?.on('error', () => {});

    child.on('exit', (code, signal) => {
      clearTimeout(startupTimer);
      clearTimeout(this.healthTimer);
      settled = true;
      if (this.child === child) {
        this.child = undefined;
        this.client?.destroy();
        this.client = undefined;
      }
      if (this.stopping) {
        logger.info(`plugin process exited (pid ${child.pid})`);
        return;
      }
      if (this.refusal) {
        this.refusedStarts++;
        const refusal = this.refusal;
        if (this.refusedStarts > this.options.maxRestarts) {
          const message =
            `${refusal.message}; gave up after ${this.options.maxRestarts} refused starts ` +
            `(deploy a matching release and restart Kibana)`;
          logger.error(`plugin process is incompatible: ${message}`);
          this.readiness.set(
            'failed',
            message,
            new PlatformSdkError('incompatible', message, { details: refusal.details })
          );
          return;
        }
        const interval = this.context.incompatibleRetryIntervalMs;
        const delay = Math.min(interval * 2 ** (this.refusedStarts - 1), interval * 10);
        this.restartTimer = setTimeout(() => this.spawnChild(), delay);
        return;
      }
      if (Date.now() - this.startedAt > STABLE_AFTER_MS) {
        this.consecutiveFailures = 0;
      }
      this.consecutiveFailures++;
      const exit = `exited (code ${code}, signal ${signal})`;
      if (this.consecutiveFailures > this.options.maxRestarts) {
        logger.error(
          `plugin process ${exit}; giving up after ${this.options.maxRestarts} restarts`
        );
        this.readiness.set(
          'failed',
          `crash loop: gave up after ${this.options.maxRestarts} restarts (last ${exit})`
        );
        return;
      }
      const delay = Math.min(MIN_BACKOFF_MS * 2 ** (this.consecutiveFailures - 1), MAX_BACKOFF_MS);
      logger.warn(
        `plugin process exited (pid ${child.pid}, code ${code}, signal ${signal}); restarting in ${delay} ms`
      );
      const reason =
        this.consecutiveFailures > 1
          ? `crash loop: ${this.consecutiveFailures} failed starts in a row (last ${exit}); restarting in ${delay} ms`
          : `restarting after it ${exit}`;
      this.readiness.set(
        'starting',
        reason,
        new PlatformSdkError('unavailable', `plugin process ${exit}`)
      );
      this.restartTimer = setTimeout(() => this.spawnChild(), delay);
    });
    child.on('error', (error) => {
      // e.g. ENOENT: the process never started, so there is no exit event to restart from.
      logger.error(`could not spawn plugin process: ${error.message}`);
      clearTimeout(startupTimer);
      settled = true;
      if (child.pid === undefined) {
        this.child = undefined;
        this.readiness.set('failed', `could not spawn: ${error.message}`);
      }
    });
  }

  /** Liveness: kill the process after `MAX_HEALTH_FAILURES` failed checks in a row. */
  private scheduleHealthCheck(child: ChildProcess, client: PluginHttpClient, failures = 0) {
    if (this.options.healthCheckIntervalMs <= 0) return;
    this.healthTimer = setTimeout(async () => {
      if (this.child !== child || this.stopping) return;
      try {
        await client.call('plugin_getHealth', undefined, { timeoutMs: PROBE_TIMEOUT_MS });
        this.scheduleHealthCheck(child, client, 0);
      } catch (error) {
        if (LOCAL_SOCKET_ERRORS.includes(error.details?.cause)) {
          // Kibana's own machine is out of sockets or descriptors (e.g. under a flood): that says
          // nothing about the plugin, so it does not count against it.
          this.context.logger.warn(`health check could not connect (${error.message})`);
          this.scheduleHealthCheck(child, client, failures);
          return;
        }
        if (failures + 1 >= MAX_HEALTH_FAILURES) {
          this.context.logger.error(
            `plugin process failed ${MAX_HEALTH_FAILURES} health checks (${error.message}); killing it`
          );
          child.kill('SIGKILL');
        } else {
          this.scheduleHealthCheck(child, client, failures + 1);
        }
      }
    }, this.options.healthCheckIntervalMs);
    this.healthTimer.unref();
  }

  whenReady(timeoutMs: number) {
    return this.readiness.wait(timeoutMs);
  }

  async call<K extends PluginOperationId>(
    operationId: K,
    body: PluginOperationTypes[K]['request'],
    options: CallOptions
  ): Promise<PluginOperationTypes[K]['response']> {
    if (!this.client) {
      throw new PlatformSdkError('unavailable', 'plugin process is not ready', {
        details: { delivered: false },
      });
    }
    return this.client.call(operationId, body, options);
  }

  async stop() {
    const client = this.isReady ? this.client : undefined;
    this.stopping = true;
    clearTimeout(this.restartTimer);
    clearTimeout(this.healthTimer);
    this.readiness.set('stopped', 'Kibana is stopping');
    if (client) {
      await runBackgroundCallback(
        (op, body, options) => client.call(op, body, options),
        this.context,
        'plugin_stop',
        STOP_CALLBACK_TIMEOUT_MS
      ).catch((error) => this.context.logger.warn(`plugin stop callback failed: ${error.message}`));
    }
    client?.destroy();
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

/** Polls `GET /v1/health` every `HEALTH_RETRY_MS` until it answers 200 or `isDone()`. */
async function waitForHealth(client: PluginHttpClient, isDone: () => boolean) {
  while (!isDone()) {
    try {
      await client.call('plugin_getHealth', undefined, { timeoutMs: PROBE_TIMEOUT_MS });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, HEALTH_RETRY_MS));
    }
  }
}

function parseLine(line: string): { type?: unknown } | undefined {
  if (!line.startsWith('{')) return undefined;
  try {
    const parsed = JSON.parse(line);
    return typeof parsed === 'object' && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function isReadyLine(message: { type?: unknown } | undefined): message is ReadyLine {
  const ready = message as ReadyLine | undefined;
  return (
    ready?.type === 'ready' &&
    typeof ready.pluginId === 'string' &&
    typeof ready.protocol === 'number' &&
    Number.isInteger(ready.port) &&
    ready.port > 0 &&
    ready.port < 65536
  );
}
