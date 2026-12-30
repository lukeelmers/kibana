/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import {
  PLUGIN_OPERATIONS,
  PlatformSdkError,
  fromErrorEnvelope,
  isErrorEnvelope,
  type PluginOperationId,
  type PluginOperationTypes,
} from '@kbn/platform-sdk';

/** HTTP + JSON client of the plugin API (`spec/plugin.openapi.yaml`). */
export class PluginHttpClient {
  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  async call<K extends PluginOperationId>(
    operationId: K,
    body: PluginOperationTypes[K]['request'],
    { token, signal, timeoutMs }: { token?: string; signal?: AbortSignal; timeoutMs?: number } = {}
  ): Promise<PluginOperationTypes[K]['response']> {
    const operation = PLUGIN_OPERATIONS[operationId];
    const signals = [signal, timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined].filter(
      (s): s is AbortSignal => s !== undefined
    );
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${operation.path}`, {
        method: operation.method,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(operation.method === 'POST' ? { 'content-type': 'application/json' } : {}),
        },
        body: operation.method === 'POST' ? JSON.stringify(body) : undefined,
        signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],
      });
    } catch (error) {
      if (signal?.aborted) {
        throw new PlatformSdkError('aborted', `${operationId} was aborted`);
      }
      throw new PlatformSdkError(
        'unavailable',
        `plugin did not answer ${operationId}: ${error.cause?.code ?? error.message}`
      );
    }
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      throw new PlatformSdkError('internal_error', `plugin returned non-JSON for ${operationId}`);
    }
    if (!response.ok) {
      if (isErrorEnvelope(parsed)) {
        throw fromErrorEnvelope(parsed);
      }
      throw new PlatformSdkError('internal_error', `plugin returned ${response.status} for ${operationId}`);
    }
    return parsed as PluginOperationTypes[K]['response'];
  }
}
