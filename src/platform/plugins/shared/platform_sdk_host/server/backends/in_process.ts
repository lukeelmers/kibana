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
  jsonRoundTrip,
  type PluginOperationId,
  type PluginOperationTypes,
} from '@kbn/platform-sdk';
import { PluginRuntime, type PluginDefinition } from '@kbn/platform-sdk-node';
import { manifestHash } from '../manifest_source';
import type { HostApiDispatcher } from '../host_api/dispatcher';
import {
  Readiness,
  initializeAndStart,
  runBackgroundCallback,
  type BackendContext,
  type CallOptions,
  type PluginBackend,
} from './types';
import { InProcessHostTransport, asOverTheWire } from './in_process_transport';
import { STOP_CALLBACK_TIMEOUT_MS } from './url';

/**
 * `in_process` placement. The plugin's handlers run in Kibana's process, but every message in both
 * directions goes through `jsonRoundTrip`, which throws on values that would not survive the wire
 * (functions, class instances, Dates, cycles...), and goes through the same authentication, scope
 * and deadline checks as out of process. This mirrors remotable's in-process backend.
 */
export class InProcessBackend implements PluginBackend {
  public readonly placement = 'in_process' as const;
  private readonly readiness: Readiness;
  private runtime?: PluginRuntime;

  constructor(
    private readonly context: BackendContext,
    private readonly dispatcher: HostApiDispatcher,
    private readonly load: () => Promise<PluginDefinition<any>>
  ) {
    this.readiness = new Readiness(context.onStateChange);
  }

  public get isReady() {
    return this.readiness.current === 'ready';
  }

  start() {
    this.readiness.set('starting');
    this.startAsync().then(
      () => this.readiness.set('ready'),
      (error) => {
        this.runtime = undefined;
        // The manifest's file path is for the operator: logged, never in responses or status.
        this.context.logger.error(
          `in-process plugin failed to start: ${error.message} (manifest loaded from ` +
            `${this.context.manifestSource})`
        );
        this.readiness.set(
          'failed',
          error.message,
          error instanceof PlatformSdkError && error.code === 'incompatible' ? error : undefined
        );
      }
    );
  }

  fail(reason: string) {
    this.readiness.set('failed', reason);
  }

  private async startAsync() {
    const definition = await this.load();
    // The bundled code must carry the manifest Kibana loaded (same manifest hash).
    const loaded = manifestHash(definition.manifest);
    if (loaded !== this.context.manifestHash) {
      const { id, version } = definition.manifest;
      throw new PlatformSdkError(
        'incompatible',
        `the bundled code carries ${id}@${version} (${loaded}), Kibana loaded ` +
          `${this.context.manifest.id}@${this.context.manifest.version} ` +
          `(${this.context.manifestHash}) at start`,
        { details: { reason: 'manifest_mismatch' } }
      );
    }
    this.runtime = new PluginRuntime({
      definition,
      secret: this.context.secret,
      transport: new InProcessHostTransport(this.dispatcher, this.context.secret),
      // Records cross the boundary as JSON too, so `meta` behaves as it does out of process.
      logSink: (record) => this.context.relog(jsonRoundTrip(record, 'log record')),
    });
    await initializeAndStart(
      (op, body, options) => this.callRuntime(op, body, options),
      this.context
    );
  }

  whenReady(timeoutMs: number) {
    return this.readiness.wait(timeoutMs);
  }

  call<K extends PluginOperationId>(
    operationId: K,
    body: PluginOperationTypes[K]['request'],
    options: CallOptions
  ): Promise<PluginOperationTypes[K]['response']> {
    if (!this.isReady) {
      return Promise.reject(new PlatformSdkError('unavailable', 'plugin is not started'));
    }
    return this.callRuntime(operationId, body, options);
  }

  /** Same contract as an HTTP call: authenticated, JSON only, aborted on the caller's signal or deadline. */
  private async callRuntime<K extends PluginOperationId>(
    operationId: K,
    body: PluginOperationTypes[K]['request'],
    { signal, timeoutMs }: CallOptions
  ): Promise<PluginOperationTypes[K]['response']> {
    const runtime = this.runtime;
    if (!runtime) {
      throw new PlatformSdkError('unavailable', 'plugin is not started');
    }
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    const interrupted = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(
          new PlatformSdkError('timeout', `plugin did not answer ${operationId} in ${timeoutMs} ms`)
        );
      }, timeoutMs);
      onAbort = () => {
        controller.abort();
        reject(new PlatformSdkError('aborted', `${operationId} was aborted`));
      };
      if (signal?.aborted) onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([
        asOverTheWire(() => {
          runtime.authenticate(this.context.secret);
          return runtime.handle(
            operationId,
            jsonRoundTrip(body, `${operationId} request`),
            controller.signal
          );
        }, operationId),
        interrupted,
      ]);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  }

  async stop() {
    if (this.isReady) {
      await runBackgroundCallback(
        (op, body, options) => this.callRuntime(op, body, options),
        this.context,
        'plugin_stop',
        STOP_CALLBACK_TIMEOUT_MS
      ).catch((error) => this.context.logger.warn(`plugin stop callback failed: ${error.message}`));
    }
    this.runtime = undefined;
    this.readiness.set('stopped', 'Kibana is stopping');
  }
}
