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
  type HttpRoutesInvokeRequest,
  type HttpRoutesInvokeResponse,
  type LogRecord,
  type PluginInitRequest,
  type PluginManifest,
} from '@kbn/platform-sdk';

/** What every backend gets from the host. */
export interface BackendContext {
  pluginId: string;
  manifest: PluginManifest;
  /** Shared secret for this plugin (tokens in both directions). */
  secret: string;
  logger: Logger;
  /** Built when the backend starts, so the host API URL is known. */
  buildInitRequest(): PluginInitRequest;
  /** Short-lived token without a scope, for init. */
  pluginToken(): string;
  /** Re-logs a record produced by the plugin. */
  relog(record: LogRecord): void;
}

/** A placement of a plugin: where its code runs and how the host reaches it. */
export interface PluginBackend {
  readonly placement: 'in_process' | 'child_process' | 'url';
  /** Starts the plugin in the background. Progress is visible through `whenReady`. */
  start(): void;
  /** Resolves when the plugin is initialized. Rejects with `unavailable` on timeout or failure. */
  whenReady(timeoutMs: number): Promise<void>;
  invokeRoute(
    request: HttpRoutesInvokeRequest,
    token: string,
    signal: AbortSignal
  ): Promise<HttpRoutesInvokeResponse>;
  stop(): Promise<void>;
}

export type ReadinessState = 'stopped' | 'starting' | 'ready' | 'failed';

/** Small state holder with waiters, shared by the backends. */
export class Readiness {
  // A backend is created when Kibana starts and is "starting" until its first start completes.
  private state: ReadinessState = 'starting';
  private reason = '';
  private waiters: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];

  public get current() {
    return this.state;
  }

  set(state: ReadinessState, reason = '') {
    this.state = state;
    this.reason = reason;
    if (state === 'ready') {
      this.flush((waiter) => waiter.resolve());
    } else if (state === 'failed' || state === 'stopped') {
      this.flush((waiter) => waiter.reject(this.unavailable()));
    }
  }

  wait(timeoutMs: number): Promise<void> {
    if (this.state === 'ready') return Promise.resolve();
    if (this.state === 'failed' || this.state === 'stopped') {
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
          new PlatformSdkError('unavailable', `plugin is not ready after ${timeoutMs} ms (${this.state})`)
        );
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  private unavailable() {
    return new PlatformSdkError('unavailable', `plugin is ${this.state}: ${this.reason}`);
  }

  private flush(fn: (waiter: { resolve: () => void; reject: (error: Error) => void }) => void) {
    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach(fn);
  }
}
