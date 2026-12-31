/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import Http from 'http';
import Https from 'https';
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

/** Sockets kept per Kibana host for host calls; more calls queue in the agent. */
const MAX_SOCKETS_PER_HOST = 64;

/**
 * HTTP + JSON client of the host API (`spec/host.openapi.yaml`). Holds no host address: each call
 * goes to the URL of the callback it is made for, so several Kibanas can share 1 plugin process.
 * Connections are kept alive and reused (up to 64 per Kibana). Redirects are never followed: a 3xx
 * is an error.
 */
export class HttpHostTransport implements HostTransport {
  private readonly agents = {
    'http:': new Http.Agent({ keepAlive: true, maxSockets: MAX_SOCKETS_PER_HOST }),
    'https:': new Https.Agent({ keepAlive: true, maxSockets: MAX_SOCKETS_PER_HOST }),
  };

  constructor(private readonly secret: string) {}

  /** Closes idle connections (on stop). */
  destroy() {
    this.agents['http:'].destroy();
    this.agents['https:'].destroy();
  }

  call<K extends HostOperationId>(
    operationId: K,
    body: HostOperationTypes[K]['request'],
    { hostUrl, scopeToken, signal }: HostCallOptions
  ): Promise<HostOperationTypes[K]['response']> {
    const operation = HOST_OPERATIONS[operationId];
    const url = new URL(`${hostUrl.replace(/\/$/, '')}${operation.path}`);
    const protocol = url.protocol as 'http:' | 'https:';
    const payload = operation.method === 'POST' ? JSON.stringify(body ?? {}) : undefined;
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new PlatformSdkError('aborted', `host call ${operationId} was aborted`));
        return;
      }
      if (protocol !== 'http:' && protocol !== 'https:') {
        reject(new PlatformSdkError('bad_request', `unsupported host URL ${hostUrl}`));
        return;
      }
      let settled = false;
      const settle = (fn: () => void) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        fn();
      };
      const request = (protocol === 'https:' ? Https : Http).request(
        url,
        {
          method: operation.method,
          agent: this.agents[protocol],
          headers: {
            [SDK_HEADERS.authorization]: `Bearer ${this.secret}`,
            [SDK_HEADERS.scope]: scopeToken,
            ...(payload !== undefined
              ? {
                  'content-type': 'application/json',
                  'content-length': Buffer.byteLength(payload),
                }
              : {}),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('error', (error) => fail(error));
          response.on('end', () =>
            settle(() => {
              try {
                resolve(
                  parseHostResponse(
                    operationId,
                    response.statusCode ?? 0,
                    Buffer.concat(chunks).toString('utf8')
                  )
                );
              } catch (error) {
                reject(error);
              }
            })
          );
        }
      );
      const fail = (error: Error) =>
        settle(() =>
          reject(
            signal?.aborted
              ? new PlatformSdkError('aborted', `host call ${operationId} was aborted`)
              : new PlatformSdkError(
                  'unavailable',
                  `host call ${operationId} failed: ${(error as NodeJS.ErrnoException).code ?? error.message}`
                )
          )
        );
      const onAbort = () => {
        settle(() =>
          reject(new PlatformSdkError('aborted', `host call ${operationId} was aborted`))
        );
        request.destroy();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      request.on('error', fail);
      request.end(payload);
    });
  }
}

function parseHostResponse<K extends HostOperationId>(
  operationId: K,
  status: number,
  text: string
): HostOperationTypes[K]['response'] {
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    throw new PlatformSdkError('internal_error', `host returned non-JSON for ${operationId}`);
  }
  if (status < 200 || status >= 300) {
    if (isErrorEnvelope(parsed)) {
      throw fromErrorEnvelope(parsed);
    }
    throw new PlatformSdkError(
      'internal_error',
      `host returned ${status}` +
        (status >= 300 && status < 400 ? ' (redirects are not followed)' : ''),
      { statusCode: status }
    );
  }
  return parsed as HostOperationTypes[K]['response'];
}
