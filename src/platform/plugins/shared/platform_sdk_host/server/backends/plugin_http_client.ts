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
  PLUGIN_OPERATIONS,
  PlatformSdkError,
  SDK_HEADERS,
  fromErrorEnvelope,
  isErrorEnvelope,
  type PluginOperationId,
  type PluginOperationTypes,
} from '@kbn/platform-sdk';

/** Sockets kept per plugin for callbacks. Callbacks beyond it queue in the agent. */
const MAX_SOCKETS = 64;
/**
 * A kept-alive socket idle this long is closed instead of reused. Below the 5 s keep-alive timeout
 * of Node's HTTP server (the spec asks plugin servers to keep idle connections at least 5 s), so a
 * callback is never written to a socket the plugin is closing, which would leave its delivery
 * unknown.
 */
export const IDLE_SOCKET_MS = 4000;
/**
 * Operations that are safe to send twice. Only these are re-sent after a reset on a reused socket
 * once bytes were written; every other callback (route invokes, task runs, contract invokes,
 * events, stop) is never re-sent once its first byte left Kibana.
 */
const IDEMPOTENT_OPERATIONS: readonly PluginOperationId[] = [
  'plugin_getHealth',
  'plugin_getManifest',
  'plugin_init',
  'plugin_start',
];

const FREE_SINCE = Symbol('freeSince');

/** Whether a TLS socket finished its handshake (a reused kept-alive socket has). */
function isSecured(socket: unknown) {
  return (
    (socket as { encrypted?: boolean; authorized?: boolean; _secureEstablished?: boolean })
      ._secureEstablished === true
  );
}

/**
 * A keep-alive agent that never hands out a socket idle for `IDLE_SOCKET_MS` or more. The check
 * runs where the agent picks a free socket. It works because Node keeps free sockets oldest first
 * and skips destroyed ones when it picks: the sockets destroyed here are a prefix of that list.
 */
function createAgent(https: boolean, maxSockets: number): Http.Agent {
  const agent = https
    ? new Https.Agent({ keepAlive: true, maxSockets })
    : new Http.Agent({ keepAlive: true, maxSockets });
  // `addRequest` is where the agent picks a free socket (not in the public typings).
  const internal = agent as unknown as { addRequest(...args: unknown[]): unknown };
  const addRequest = internal.addRequest.bind(agent);
  internal.addRequest = (...args: unknown[]) => {
    const now = Date.now();
    for (const sockets of Object.values(agent.freeSockets)) {
      for (const socket of sockets ?? []) {
        const since = (socket as unknown as Record<symbol, number>)[FREE_SINCE];
        if (since !== undefined && now - since >= IDLE_SOCKET_MS) socket.destroy();
      }
    }
    return addRequest(...args);
  };
  agent.on('free', (socket) => {
    (socket as unknown as Record<symbol, number>)[FREE_SINCE] = Date.now();
  });
  return agent;
}
/** Default cap of a response body read from a plugin. */
export const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

/**
 * Socket errors raised by this machine (out of ports or file descriptors), which say nothing about
 * whether the plugin is alive.
 */
export const LOCAL_SOCKET_ERRORS = ['EADDRNOTAVAIL', 'EMFILE', 'ENFILE', 'ENOBUFS'];

export interface PluginHttpClientOptions {
  /** Largest response body read; a larger one fails the call with `internal_error`. */
  maxResponseBytes?: number;
}

/**
 * HTTP + JSON client of the plugin API (`spec/plugin.openapi.yaml`). Sends the shared secret as
 * `authorization: Bearer <secret>` on every operation except health.
 * - Connections are kept alive and reused (up to `MAX_SOCKETS` per plugin). Health and manifest
 *   probes use their own small pool, so a flood of callbacks does not starve the liveness check.
 * - Redirects are never followed: a 3xx is an error like any other non-2xx without an envelope.
 * - Delivery: a call is "not delivered" (`details.delivered: false`) only when it failed before any
 *   byte of the request was written (connection refused, or reset before writing). Once a byte was
 *   written the plugin may have started it, so it counts as delivered: a task run then uses an
 *   attempt, and nothing is re-sent except the idempotent lifecycle operations.
 */
export class PluginHttpClient {
  private readonly baseUrl: URL;
  private readonly transport: typeof Http | typeof Https;
  private readonly agent: Http.Agent;
  private readonly probeAgent: Http.Agent;
  private readonly maxResponseBytes: number;

  constructor(
    baseUrl: string,
    private readonly secret: string,
    options: PluginHttpClientOptions = {}
  ) {
    this.baseUrl = new URL(baseUrl.replace(/\/$/, ''));
    const https = this.baseUrl.protocol === 'https:';
    this.transport = https ? Https : Http;
    this.agent = createAgent(https, MAX_SOCKETS);
    this.probeAgent = createAgent(https, 2);
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  }

  /** Closes idle sockets. Calls made afterwards open new ones. */
  destroy() {
    this.agent.destroy();
    this.probeAgent.destroy();
  }

  /** Calls 1 operation. A missed deadline rejects with `timeout`, a caller abort with `aborted`. */
  async call<K extends PluginOperationId>(
    operationId: K,
    body: PluginOperationTypes[K]['request'],
    { signal, timeoutMs }: { signal?: AbortSignal; timeoutMs: number }
  ): Promise<PluginOperationTypes[K]['response']> {
    if (signal?.aborted) {
      throw new PlatformSdkError('aborted', `${operationId} was aborted`, {
        details: { delivered: false },
      });
    }
    const deadline = Date.now() + timeoutMs;
    try {
      return await this.send(operationId, body, signal, deadline, timeoutMs);
    } catch (error) {
      // A kept-alive socket the plugin closed in the meantime fails at once with ECONNRESET. Node's
      // documented answer is to retry on a fresh socket. Done only when nothing was written, or for
      // idempotent operations (see `IDEMPOTENT_OPERATIONS`).
      if (error.details?.retryable && Date.now() < deadline) {
        return await this.send(operationId, body, signal, deadline, timeoutMs);
      }
      throw error;
    }
  }

  private send<K extends PluginOperationId>(
    operationId: K,
    body: PluginOperationTypes[K]['request'],
    signal: AbortSignal | undefined,
    deadline: number,
    timeoutMs: number
  ): Promise<PluginOperationTypes[K]['response']> {
    const operation = PLUGIN_OPERATIONS[operationId];
    const payload = operation.method === 'POST' ? JSON.stringify(body) : undefined;
    const probe = operationId === 'plugin_getHealth' || operationId === 'plugin_getManifest';

    return new Promise((resolve, reject) => {
      /** The plugin started answering. */
      let delivered = false;
      let settled = false;
      let socket: { bytesWritten: number } | undefined;
      let bytesBefore = 0;
      /** Bytes can only reach the plugin over a connected socket. */
      let connected = false;
      const settle = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        fn();
      };

      const request = this.transport.request(
        new URL(`${this.baseUrl.pathname.replace(/\/$/, '')}${operation.path}`, this.baseUrl),
        {
          method: operation.method,
          agent: probe ? this.probeAgent : this.agent,
          headers: {
            ...(operation.auth !== 'none'
              ? { [SDK_HEADERS.authorization]: `Bearer ${this.secret}` }
              : {}),
            ...(payload !== undefined
              ? {
                  'content-type': 'application/json',
                  'content-length': Buffer.byteLength(payload),
                }
              : {}),
          },
        },
        (response) => {
          delivered = true;
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > this.maxResponseBytes) {
              response.destroy();
              request.destroy();
              settle(() =>
                reject(
                  new PlatformSdkError(
                    'internal_error',
                    `plugin response to ${operationId} exceeds ${this.maxResponseBytes} bytes`
                  )
                )
              );
              return;
            }
            chunks.push(chunk);
          });
          response.on('error', (error) => fail(error));
          response.on('end', () =>
            settle(() => {
              try {
                resolve(
                  parseResponse(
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

      const fail = (error: NodeJS.ErrnoException) => {
        settle(() => {
          const wrote =
            connected && (requestFlushed || (socket ? socket.bytesWritten > bytesBefore : false));
          const retryable =
            !delivered &&
            (request as Http.ClientRequest).reusedSocket &&
            error.code === 'ECONNRESET' &&
            (!wrote || IDEMPOTENT_OPERATIONS.includes(operationId));
          reject(
            new PlatformSdkError(
              'unavailable',
              `plugin did not answer ${operationId}: ${error.code ?? error.message}`,
              {
                details: {
                  delivered: delivered || wrote,
                  ...(error.code ? { cause: error.code } : {}),
                  ...(retryable ? { retryable: true } : {}),
                },
              }
            )
          );
        });
      };

      let requestFlushed = false;
      request.on('socket', (assigned) => {
        socket = assigned;
        bytesBefore = assigned.bytesWritten;
        // Over TLS, bytes reach the plugin only after the handshake: handshake bytes written before
        // a failed handshake must not count the call as delivered.
        const ready = this.baseUrl.protocol === 'https:' ? 'secureConnect' : 'connect';
        if (assigned.connecting || (ready === 'secureConnect' && !isSecured(assigned))) {
          assigned.once(ready, () => (connected = true));
        } else {
          connected = true;
        }
      });
      request.on('finish', () => {
        requestFlushed = true;
      });
      request.on('error', (error) => fail(error));

      const timer = setTimeout(
        () => {
          settle(() =>
            reject(
              new PlatformSdkError(
                'timeout',
                `plugin did not answer ${operationId} in ${timeoutMs} ms`,
                { details: { delivered: connected && requestFlushed } }
              )
            )
          );
          request.destroy();
        },
        Math.max(0, deadline - Date.now())
      );

      const onAbort = () => {
        settle(() =>
          reject(
            new PlatformSdkError('aborted', `${operationId} was aborted`, {
              details: { delivered: connected && requestFlushed },
            })
          )
        );
        request.destroy();
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      request.end(payload);
    });
  }
}

function parseResponse<K extends PluginOperationId>(
  operationId: K,
  status: number,
  text: string
): PluginOperationTypes[K]['response'] {
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    throw new PlatformSdkError('internal_error', `plugin returned non-JSON for ${operationId}`);
  }
  if (status < 200 || status >= 300) {
    if (isErrorEnvelope(parsed)) {
      throw fromErrorEnvelope(parsed);
    }
    throw new PlatformSdkError(
      'internal_error',
      `plugin returned ${status} for ${operationId}` +
        (status >= 300 && status < 400 ? ' (redirects are not followed)' : '')
    );
  }
  return parsed as PluginOperationTypes[K]['response'];
}
