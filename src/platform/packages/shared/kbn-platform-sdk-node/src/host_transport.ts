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
  SDK_HEADERS,
  fromErrorEnvelope,
  isErrorEnvelope,
  type HostOperationId,
  type HostOperationTypes,
} from '@kbn/platform-sdk';

export interface HostCallOptions {
  /** Base URL of the host API, from the envelope of the callback being served. */
  hostUrl: string;
  /** Scope token from the same envelope, sent as `kbn-sdk-scope`. */
  scopeToken: string;
  signal?: AbortSignal;
}

/**
 * How the plugin runtime reaches the host. The HTTP implementation below is used out of process;
 * the host's in-process backend provides one that calls the host dispatcher directly (after a JSON
 * round trip). Every call is made in a scope: there is no unscoped host call.
 */
export interface HostTransport {
  call<K extends HostOperationId>(
    operationId: K,
    body: HostOperationTypes[K]['request'],
    options: HostCallOptions
  ): Promise<HostOperationTypes[K]['response']>;
}

/** HTTP + JSON client of the host API (`spec/host.openapi.yaml`). Holds no host address. */
export class HttpHostTransport implements HostTransport {
  constructor(private readonly secret: string) {}

  async call<K extends HostOperationId>(
    operationId: K,
    body: HostOperationTypes[K]['request'],
    { hostUrl, scopeToken, signal }: HostCallOptions
  ): Promise<HostOperationTypes[K]['response']> {
    const operation = HOST_OPERATIONS[operationId];
    let response: Response;
    try {
      response = await fetch(`${hostUrl.replace(/\/$/, '')}${operation.path}`, {
        method: operation.method,
        headers: {
          [SDK_HEADERS.authorization]: `Bearer ${this.secret}`,
          [SDK_HEADERS.scope]: scopeToken,
          ...(operation.method === 'POST' ? { 'content-type': 'application/json' } : {}),
        },
        body: operation.method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
        signal,
      });
    } catch (error) {
      if (signal?.aborted) {
        throw new PlatformSdkError('aborted', `host call ${operationId} was aborted`);
      }
      throw new PlatformSdkError(
        'unavailable',
        `host call ${operationId} failed: ${error.message}`
      );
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
