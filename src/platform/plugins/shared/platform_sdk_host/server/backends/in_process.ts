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
  fromErrorEnvelope,
  jsonRoundTrip,
  toErrorEnvelope,
  type HostOperationId,
  type HostOperationTypes,
  type HttpRoutesInvokeRequest,
  type HttpRoutesInvokeResponse,
  type PluginDefinition,
} from '@kbn/platform-sdk';
import { PluginRuntime, type HostCallOptions, type HostTransport } from '@kbn/platform-sdk-node';
import type { HostApiDispatcher } from '../host_api/dispatcher';
import { Readiness, type BackendContext, type PluginBackend } from './types';

/**
 * Runs an error through the envelope and back, so in-process callers see exactly the error a remote
 * caller would see (code, message, status), and nothing else.
 */
async function asOverTheWire<T>(fn: () => Promise<T>, what: string): Promise<T> {
  let result: T;
  try {
    result = await fn();
  } catch (error) {
    throw fromErrorEnvelope(jsonRoundTrip(toErrorEnvelope(error), `${what} error`));
  }
  return jsonRoundTrip(result, `${what} response`);
}

/**
 * Host transport for the in-process runtime: calls the dispatcher directly, with every message
 * checked and copied through JSON.
 */
class InProcessHostTransport implements HostTransport {
  constructor(private readonly dispatcher: HostApiDispatcher) {}

  call<K extends HostOperationId>(
    operationId: K,
    body: HostOperationTypes[K]['request'],
    { token, signal }: HostCallOptions
  ): Promise<HostOperationTypes[K]['response']> {
    return asOverTheWire(
      () =>
        this.dispatcher.dispatch(
          operationId,
          jsonRoundTrip(body, `${operationId} request`),
          token,
          signal
        ),
      operationId
    );
  }
}

/**
 * `in_process` placement. The plugin's handlers run in Kibana's process, but every message in both
 * directions goes through `jsonRoundTrip`, which throws on values that would not survive the wire
 * (functions, class instances, Dates, cycles...). This mirrors remotable's in-process backend.
 */
export class InProcessBackend implements PluginBackend {
  public readonly placement = 'in_process' as const;
  private readonly readiness = new Readiness();
  private runtime?: PluginRuntime;

  constructor(
    private readonly context: BackendContext,
    private readonly dispatcher: HostApiDispatcher,
    private readonly load: () => Promise<PluginDefinition<any>>
  ) {}

  start() {
    this.readiness.set('starting');
    this.startAsync().then(
      () => this.readiness.set('ready'),
      (error) => {
        this.context.logger.error(`in-process plugin failed to start: ${error.message}`);
        this.readiness.set('failed', error.message);
      }
    );
  }

  private async startAsync() {
    const definition = await this.load();
    const { id, version } = definition.manifest;
    if (id !== this.context.manifest.id || version !== this.context.manifest.version) {
      throw new PlatformSdkError(
        'incompatible',
        `loaded ${id}@${version}, registered ${this.context.manifest.id}@${this.context.manifest.version}`
      );
    }
    const runtime = new PluginRuntime({
      definition,
      secret: this.context.secret,
      transport: new InProcessHostTransport(this.dispatcher),
      logSink: (record) => this.context.relog(record),
    });
    const initRequest = jsonRoundTrip(this.context.buildInitRequest(), 'plugin_init request');
    await asOverTheWire(() => runtime.init(initRequest, this.context.pluginToken()), 'plugin_init');
    this.runtime = runtime;
  }

  whenReady(timeoutMs: number) {
    return this.readiness.wait(timeoutMs);
  }

  invokeRoute(
    request: HttpRoutesInvokeRequest,
    token: string,
    signal: AbortSignal
  ): Promise<HttpRoutesInvokeResponse> {
    const runtime = this.runtime;
    if (!runtime) {
      return Promise.reject(new PlatformSdkError('unavailable', 'plugin is not started'));
    }
    return asOverTheWire(
      () =>
        runtime.invokeRoute(jsonRoundTrip(request, 'http_routes_v1_invoke request'), token, signal),
      'http_routes_v1_invoke'
    );
  }

  async stop() {
    this.runtime = undefined;
    this.readiness.set('stopped', 'Kibana is stopping');
  }
}
