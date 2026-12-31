/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { isDeepStrictEqual } from 'util';
import {
  PlatformSdkError,
  type PluginOperationId,
  type PluginOperationTypes,
} from '@kbn/platform-sdk';
import { PluginHttpClient } from './plugin_http_client';
import {
  Readiness,
  initializeAndStart,
  runBackgroundCallback,
  type BackendContext,
  type CallOptions,
  type PluginBackend,
} from './types';

const MIN_RETRY_MS = 1000;
const MAX_RETRY_MS = 30_000;
/** Timeout of 1 health or manifest request. */
export const PROBE_TIMEOUT_MS = 5000;
/** Time the plugin's `stop` callback may take when Kibana stops. */
export const STOP_CALLBACK_TIMEOUT_MS = 5000;

/**
 * Health, manifest check, init and start against a plugin process at `client`. Shared by the url
 * and child_process backends.
 */
export async function connectAndInit(client: PluginHttpClient, context: BackendContext) {
  await client.call('plugin_getHealth', undefined, { timeoutMs: PROBE_TIMEOUT_MS });
  const manifest = await client.call('plugin_getManifest', undefined, {
    timeoutMs: PROBE_TIMEOUT_MS,
  });
  if (manifest?.id !== context.manifest.id || manifest.version !== context.manifest.version) {
    throw new PlatformSdkError(
      'incompatible',
      `process serves ${manifest?.id}@${manifest?.version}, Kibana registered ` +
        `${context.manifest.id}@${context.manifest.version}`
    );
  }
  // Kibana registered routes and permissions from its copy: the process must serve the same one.
  if (!isDeepStrictEqual(manifest, JSON.parse(JSON.stringify(context.manifest)))) {
    throw new PlatformSdkError(
      'incompatible',
      `process serves a different manifest for ${manifest.id}@${manifest.version} than the one Kibana registered`
    );
  }
  await initializeAndStart((op, body, options) => client.call(op, body, options), context);
}

export interface UrlBackendOptions {
  /** Interval of reconnect attempts once the service was ready and was lost. */
  reconnectIntervalMs?: number;
  maxResponseBytes?: number;
}

/**
 * `url` placement: a service started independently (any language). Kibana does not manage its
 * lifecycle. It connects at start, retrying with backoff (1 s to 30 s) until the service answers.
 * When a call finds a service that was ready unavailable, the backend reconnects (repeating init and
 * start) every `reconnectIntervalMs`, and meanwhile every callback fails at once with
 * `503 unavailable` (fail fast, see `Readiness`). The service learns the host address from each
 * callback, so it keeps working when Kibana restarts on a new port.
 */
export class UrlBackend implements PluginBackend {
  public readonly placement = 'url' as const;
  private readonly readiness = new Readiness();
  private readonly client: PluginHttpClient;
  private retryTimer?: NodeJS.Timeout;
  private retryDelay = MIN_RETRY_MS;
  private stopped = false;
  private connecting = false;

  private readonly reconnectIntervalMs: number;

  constructor(
    private readonly context: BackendContext,
    url: string,
    options: UrlBackendOptions = {}
  ) {
    this.client = new PluginHttpClient(url, context.secret, {
      maxResponseBytes: options.maxResponseBytes,
    });
    this.reconnectIntervalMs = options.reconnectIntervalMs ?? MIN_RETRY_MS;
  }

  public get isReady() {
    return this.readiness.current === 'ready';
  }

  start() {
    this.stopped = false;
    this.readiness.set('starting');
    this.connect();
  }

  fail(reason: string) {
    this.stopped = true;
    this.readiness.set('failed', reason);
  }

  private connect(reason = '') {
    if (this.stopped || this.connecting) return;
    this.connecting = true;
    clearTimeout(this.retryTimer);
    if (this.readiness.current !== 'starting') {
      this.readiness.set('starting', reason);
    }
    connectAndInit(this.client, this.context).then(
      () => {
        this.connecting = false;
        this.retryDelay = MIN_RETRY_MS;
        this.readiness.set('ready');
        this.context.logger.info('connected to remote plugin service');
      },
      (error) => {
        this.connecting = false;
        if (this.stopped) return;
        if (error instanceof PlatformSdkError && error.code === 'incompatible') {
          this.context.logger.error(`remote plugin is incompatible: ${error.message}`);
          this.readiness.set('failed', error.message);
          return;
        }
        // Before the first start: backoff. After a loss: a fixed short interval, since callbacks
        // fail while the service is away and it usually comes back quickly (a restart).
        const delay = this.readiness.hasBeenReady ? this.reconnectIntervalMs : this.retryDelay;
        this.context.logger.warn(
          `remote plugin not reachable (${error.message}); retrying in ${delay} ms`
        );
        this.retryTimer = setTimeout(() => this.connect(), delay);
        if (!this.readiness.hasBeenReady) {
          this.retryDelay = Math.min(this.retryDelay * 2, MAX_RETRY_MS);
        }
      }
    );
  }

  whenReady(timeoutMs: number) {
    return this.readiness.wait(timeoutMs);
  }

  async call<K extends PluginOperationId>(
    operationId: K,
    body: PluginOperationTypes[K]['request'],
    options: CallOptions
  ): Promise<PluginOperationTypes[K]['response']> {
    try {
      return await this.client.call(operationId, body, options);
    } catch (error) {
      if (error instanceof PlatformSdkError && error.code === 'unavailable') {
        // The service went away or restarted and lost its init state: later callbacks fail fast
        // until a reconnect succeeds.
        this.connect(error.message);
      }
      throw error;
    }
  }

  async stop() {
    const wasReady = this.isReady;
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.readiness.set('stopped', 'Kibana is stopping');
    if (wasReady) {
      await runBackgroundCallback(
        (op, body, options) => this.client.call(op, body, options),
        this.context,
        'plugin_stop',
        STOP_CALLBACK_TIMEOUT_MS
      ).catch((error) => this.context.logger.warn(`plugin stop callback failed: ${error.message}`));
    }
    this.client.destroy();
  }
}
