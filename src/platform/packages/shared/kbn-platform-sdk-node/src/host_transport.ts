/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import {
  HOST_OPERATIONS,
  PlatformSdkError,
  fromErrorEnvelope,
  isErrorEnvelope,
  type HostOperationId,
  type HostOperationTypes,
} from '@kbn/platform-sdk';

export interface HostCallOptions {
  /** Scope token or plugin token, sent as `Authorization: Bearer <token>`. */
  token: string;
  signal?: AbortSignal;
}

/**
 * How the plugin runtime reaches the host. The HTTP implementation below is used out of process;
 * the host's in-process backend provides one that calls the host adapters directly (after a JSON
 * round trip).
 */
export interface HostTransport {
  call<K extends HostOperationId>(
    operationId: K,
    body: HostOperationTypes[K]['request'],
    options: HostCallOptions
  ): Promise<HostOperationTypes[K]['response']>;
}

/** HTTP + JSON client of the host API (`spec/host.openapi.yaml`). */
export class HttpHostTransport implements HostTransport {
  private baseUrl?: string;

  constructor(baseUrl?: string) {
    this.baseUrl = baseUrl?.replace(/\/$/, '');
  }

  /** The host URL can arrive late, in `plugin_init`. */
  setBaseUrl(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  async call<K extends HostOperationId>(
    operationId: K,
    body: HostOperationTypes[K]['request'],
    { token, signal }: HostCallOptions
  ): Promise<HostOperationTypes[K]['response']> {
    if (!this.baseUrl) {
      throw new PlatformSdkError('unavailable', 'host URL is not known yet (plugin not initialized)');
    }
    const operation = HOST_OPERATIONS[operationId];
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${operation.path}`, {
        method: operation.method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(operation.method === 'POST' ? { 'content-type': 'application/json' } : {}),
        },
        body: operation.method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
        signal,
      });
    } catch (error) {
      if (signal?.aborted) {
        throw new PlatformSdkError('aborted', `host call ${operationId} was aborted`);
      }
      throw new PlatformSdkError('unavailable', `host call ${operationId} failed: ${error.message}`);
    }

    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      throw new PlatformSdkError('internal_error', `host returned non-JSON for ${operationId}`);
    }
    if (!response.ok) {
      if (isErrorEnvelope(parsed)) {
        throw fromErrorEnvelope(parsed);
      }
      throw new PlatformSdkError('internal_error', `host returned ${response.status}`, {
        statusCode: response.status,
      });
    }
    return parsed as HostOperationTypes[K]['response'];
  }
}
