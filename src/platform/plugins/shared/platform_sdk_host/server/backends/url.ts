/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import {
  PlatformSdkError,
  type HttpRoutesInvokeRequest,
  type HttpRoutesInvokeResponse,
} from '@kbn/platform-sdk';
import { PluginHttpClient } from './plugin_http_client';
import { Readiness, type BackendContext, type PluginBackend } from './types';

const MIN_RETRY_MS = 1000;
const MAX_RETRY_MS = 30_000;

/**
 * Health, manifest check and init against a plugin process at `client`. Shared by the url and
 * child_process backends.
 */
export async function connectAndInit(client: PluginHttpClient, context: BackendContext) {
  await client.call('plugin_getHealth', undefined, { timeoutMs: 5000 });
  const manifest = await client.call('plugin_getManifest', undefined, { timeoutMs: 5000 });
  if (manifest.id !== context.manifest.id || manifest.version !== context.manifest.version) {
    throw new PlatformSdkError(
      'incompatible',
      `process serves ${manifest.id}@${manifest.version}, Kibana registered ` +
        `${context.manifest.id}@${context.manifest.version}`
    );
  }
  await client.call('plugin_init', context.buildInitRequest(), {
    token: context.pluginToken(),
    timeoutMs: 60_000,
  });
}

/**
 * `url` placement: a service started independently (any language). Kibana does not manage its
 * lifecycle. It connects at start, retries with backoff until the service answers, and reconnects
 * (re-running the idempotent init) when a call finds the service unavailable.
 */
export class UrlBackend implements PluginBackend {
  public readonly placement = 'url' as const;
  private readonly readiness = new Readiness();
  private readonly client: PluginHttpClient;
  private retryTimer?: NodeJS.Timeout;
  private retryDelay = MIN_RETRY_MS;
  private stopped = false;
  private connecting = false;

  constructor(private readonly context: BackendContext, url: string) {
    this.client = new PluginHttpClient(url);
  }

  start() {
    this.stopped = false;
    this.connect();
  }

  private connect() {
    if (this.stopped || this.connecting) return;
    this.connecting = true;
    if (this.readiness.current !== 'starting') {
      this.readiness.set('starting');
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
        this.context.logger.warn(
          `remote plugin not reachable (${error.message}); retrying in ${this.retryDelay} ms`
        );
        this.retryTimer = setTimeout(() => this.connect(), this.retryDelay);
        this.retryDelay = Math.min(this.retryDelay * 2, MAX_RETRY_MS);
      }
    );
  }

  whenReady(timeoutMs: number) {
    return this.readiness.wait(timeoutMs);
  }

  async invokeRoute(
    request: HttpRoutesInvokeRequest,
    token: string,
    signal: AbortSignal
  ): Promise<HttpRoutesInvokeResponse> {
    try {
      return await this.client.call('http_routes_v1_invoke', request, { token, signal });
    } catch (error) {
      if (error instanceof PlatformSdkError && error.code === 'unavailable') {
        // The service went away or restarted and lost its init state.
        this.connect();
      }
      throw error;
    }
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.readiness.set('stopped', 'Kibana is stopping');
  }
}
