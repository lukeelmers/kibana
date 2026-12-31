/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { Logger } from '@kbn/logging';
import {
  PlatformSdkError,
  type PluginInitRequest,
  type PluginManifest,
  type PluginOperationId,
  type PluginOperationTypes,
} from '@kbn/platform-sdk';
import type { OpenCallback } from '../callbacks';

/** What every backend gets from the host. */
export interface BackendContext {
  pluginId: string;
  manifest: PluginManifest;
  /** Shared secret for this plugin (bearer credential in both directions). */
  secret: string;
  logger: Logger;
  /** Built when the backend connects, so it carries the current log level. */
  buildInitRequest(): PluginInitRequest;
  /** Opens a background scope for a lifecycle or event callback. */
  openBackground(): Promise<OpenCallback>;
  /** Re-logs a record produced by the plugin. Returns false when the record is malformed. */
  relog(record: unknown): boolean;
  /** Time allowed for init plus start. */
  startupTimeoutMs: number;
  /**
   * Hash of the manifest Kibana loaded at start (`sha256:<hex>` of its RFC 8785 canonical JSON). The
   * process must serve a manifest with the same hash (the same manifest; the code may differ).
   */
  manifestHash: string;
  /** Where Kibana loaded the manifest from, for messages. */
  manifestSource: string;
  /** Interval of connect attempts after an `incompatible` refusal at connect. */
  incompatibleRetryIntervalMs: number;
  /** Told about every readiness change (status, introspection). */
  onStateChange?(change: ReadinessChange): void;
}

export interface ReadinessChange {
  state: ReadinessState;
  /** `reconnecting` when a plugin that was ready is starting again. */
  detail: ReadinessState | 'reconnecting';
  reason: string;
  /**
   * The failure, for `failed` (e.g. `incompatible` with its details), or what caused another state
   * (the crash a restart follows).
   */
  error?: PlatformSdkError;
}

export interface CallOptions {
  /** The end user request was aborted: abort the callback. */
  signal?: AbortSignal;
  /** Deadline of the callback. Exceeding it rejects with `timeout`. */
  timeoutMs: number;
}

/** Calls 1 plugin operation. */
export type PluginCall = <K extends PluginOperationId>(
  operationId: K,
  body: PluginOperationTypes[K]['request'],
  options: CallOptions
) => Promise<PluginOperationTypes[K]['response']>;

/** A placement of a plugin: where its code runs and how the host reaches it. */
export interface PluginBackend {
  readonly placement: 'in_process' | 'child_process' | 'url';
  /** Starts the plugin in the background. Progress is visible through `whenReady`. */
  start(): void;
  /**
   * Resolves when the plugin is initialized. Rejects with `unavailable` on timeout or failure, and at
   * once when the plugin was ready before and is currently lost (see `Readiness`). A plugin refused
   * at connect rejects with `incompatible` (and its details) instead.
   */
  whenReady(timeoutMs: number): Promise<void>;
  /** `true` once initialized and started, until it stops or fails. */
  readonly isReady: boolean;
  /** Marks the backend failed before it could start (e.g. the host API listener did not start). */
  fail(reason: string): void;
  /** Calls a plugin operation on the ready plugin. */
  call: PluginCall;
  /** Runs the plugin's `stop` callback (best effort), then stops the plugin. */
  stop(): Promise<void>;
}

/**
 * Init, then the `start` lifecycle callback in a background scope. Shared by every backend, so a
 * plugin is driven the same way in every placement. Init is repeatable on the plugin side; start
 * runs each time a host (re)connects.
 */
export async function initializeAndStart(call: PluginCall, context: BackendContext) {
  await call('plugin_init', context.buildInitRequest(), { timeoutMs: context.startupTimeoutMs });
  await runBackgroundCallback(call, context, 'plugin_start');
}

/** Runs a lifecycle callback in a fresh background scope and closes the scope afterwards. */
export async function runBackgroundCallback(
  call: PluginCall,
  context: BackendContext,
  operationId: 'plugin_start' | 'plugin_stop',
  timeoutMs?: number
) {
  const callback = await context.openBackground();
  try {
    await call(operationId, callback.envelope, {
      timeoutMs: Math.min(timeoutMs ?? callback.timeoutMs, callback.timeoutMs),
    });
  } finally {
    callback.close();
  }
}

export type ReadinessState = 'stopped' | 'starting' | 'ready' | 'failed';

/**
 * Small state holder with waiters, shared by the backends.
 *
 * Fail fast: only the first start is waited for (Kibana starting, the process booting). Once the
 * plugin was ready and is lost, `wait` rejects at once with `unavailable` while the backend
 * reconnects or restarts in the background, so callers never queue behind a dead plugin.
 */
export class Readiness {
  private state: ReadinessState = 'stopped';
  private reason = 'not started';
  private failure?: PlatformSdkError;
  private wasReady = false;
  private waiters: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];

  constructor(private readonly onChange?: (change: ReadinessChange) => void) {}

  /** The failure of a `failed` state that carries its own code (e.g. `incompatible`). */
  public get error() {
    return this.state === 'failed' ? this.failure : undefined;
  }

  public get current() {
    return this.state;
  }

  /** `true` once the plugin was ready at least once. */
  public get hasBeenReady() {
    return this.wasReady;
  }

  /**
   * Moves to `state`. A `failed` state may carry the error callers get (e.g. `incompatible` with
   * details); otherwise they get `unavailable`. Another state may carry the error that caused it
   * (e.g. the crash a restart follows): it is reported as the last error and replaces an older one.
   */
  set(state: ReadinessState, reason = '', error?: PlatformSdkError) {
    const changed =
      state !== this.state || reason !== this.reason || error?.message !== this.failure?.message;
    const detail = state === 'starting' && this.wasReady ? 'reconnecting' : state;
    this.state = state;
    this.reason = reason;
    this.failure = state === 'failed' ? error : undefined;
    if (changed) this.onChange?.({ state, detail, reason, ...(error ? { error } : {}) });
    if (state === 'ready') {
      this.wasReady = true;
      this.flush((waiter) => waiter.resolve());
    } else if (state === 'failed' || state === 'stopped' || this.wasReady) {
      this.flush((waiter) => waiter.reject(this.unavailable()));
    }
  }

  wait(timeoutMs: number): Promise<void> {
    if (this.state === 'ready') return Promise.resolve();
    if (this.state === 'failed' || this.state === 'stopped' || this.wasReady) {
      return Promise.reject(this.unavailable());
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (error: Error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(
          new PlatformSdkError(
            'unavailable',
            `plugin is not ready after ${timeoutMs} ms (${this.state})`,
            { details: { delivered: false, state: this.state } }
          )
        );
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  private unavailable() {
    if (this.state === 'failed' && this.failure) return this.failure;
    const state = this.state === 'starting' && this.wasReady ? 'reconnecting' : this.state;
    return new PlatformSdkError(
      'unavailable',
      `plugin is ${state}${this.reason ? `: ${this.reason}` : ''}`,
      { details: { delivered: false, state } }
    );
  }

  private flush(fn: (waiter: { resolve: () => void; reject: (error: Error) => void }) => void) {
    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach(fn);
  }
}
