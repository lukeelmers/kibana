/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import Http from 'http';
import type { AddressInfo, Socket } from 'net';
import type { Logger } from '@kbn/logging';
import { PlatformSdkError, SDK_HEADERS, toErrorEnvelope } from '@kbn/platform-sdk';
import { bearerValue, headerValue } from '@kbn/platform-sdk-node';
import type { HostApiDispatcher } from './dispatcher';

/**
 * Connection limits of the listener. `MAX_CONNECTIONS` is shared by every plugin: a connection is
 * not attributed to a plugin before its first request is authenticated. Once attributed, a plugin
 * may hold at most `maxConnectionsPerPlugin` (default `MAX_CONNECTIONS_PER_PLUGIN`); a request on a
 * new connection over that is answered `429 rate_limited` and the connection is closed. Runtimes
 * keep a bounded keep-alive pool each (the Node runtime: 64 sockets per host).
 *
 * Known gap: connections that never send an authenticated request (from any local process) count
 * only against `MAX_CONNECTIONS`, bounded in time by `HEADERS_TIMEOUT_MS` per request and the
 * keep-alive timeout between requests.
 */
const MAX_CONNECTIONS = 512;
const MAX_CONNECTIONS_PER_PLUGIN = 128;
const HEADERS_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 60_000;
const KEEP_ALIVE_TIMEOUT_MS = 5000;

export interface HostApiServerOptions {
  host: string;
  port: number;
  publicUrl?: string;
  dev: boolean;
  /** Connections 1 plugin may hold open (`MAX_CONNECTIONS_PER_PLUGIN` by default). */
  maxConnectionsPerPlugin?: number;
}

/**
 * The plugin to host API listener (HTTP + JSON). It is a plain Node server, separate from Kibana's
 * public HTTP server, bound to a loopback address on an ephemeral port by default. It authenticates
 * each call from its headers before it reads the body, and reads at most the scope's body limit.
 */
export class HostApiServer {
  private server?: Http.Server;
  private baseUrl?: string;
  /** The plugin each connection was attributed to, at its first authenticated request. */
  private readonly socketOwners = new WeakMap<Socket, string>();
  private readonly connectionsByPlugin = new Map<string, number>();

  constructor(
    private readonly dispatcher: HostApiDispatcher,
    private readonly logger: Logger,
    private readonly options: HostApiServerOptions
  ) {}

  public get url() {
    if (!this.baseUrl) {
      throw new Error('host API server is not started');
    }
    return this.baseUrl;
  }

  async start() {
    if (this.server) return;
    const server = Http.createServer((req, res) => this.handle(req, res));
    server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
    server.headersTimeout = HEADERS_TIMEOUT_MS;
    server.requestTimeout = REQUEST_TIMEOUT_MS;
    server.maxConnections = MAX_CONNECTIONS;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.options.port, this.options.host, () => resolve());
    });
    this.server = server;
    const { address, port } = server.address() as AddressInfo;
    const host = address.includes(':') ? `[${address}]` : address;
    this.baseUrl = this.options.publicUrl?.replace(/\/$/, '') ?? `http://${host}:${port}`;
    this.logger.info(`platform SDK host API listening on ${this.baseUrl}`);
  }

  async stop() {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  private async handle(req: Http.IncomingMessage, res: Http.ServerResponse) {
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    const path = (req.url ?? '/').split('?')[0];
    const operationId = this.dispatcher.operationAt(req.method, path);
    let authenticated = false;
    try {
      if (!operationId) {
        throw new PlatformSdkError('not_found', `no operation for ${req.method} ${path}`);
      }
      const call = this.dispatcher.authenticate(operationId, {
        secret: bearerValue(req.headers[SDK_HEADERS.authorization]),
        scopeToken: headerValue(req.headers[SDK_HEADERS.scope]),
      });
      authenticated = true;
      this.attribute(req.socket, call.target.id, res);
      // The quota is taken before the body is read, so a slow upload holds 1 of the plugin's slots.
      const release = this.dispatcher.reserve(call);
      try {
        const body =
          req.method === 'POST' ? await readJson(req, call.scope.maxBodyBytes) : undefined;
        send(
          res,
          200,
          await this.dispatcher.executeReserved(call, body as never, controller.signal)
        );
      } finally {
        release();
      }
    } catch (error) {
      // No stacks before authentication, and only in development mode after it.
      const envelope = toErrorEnvelope(error, { includeStack: authenticated && this.options.dev });
      if (envelope.error.code === 'internal_error') {
        this.logger.error(`host API ${operationId ?? path} failed: ${envelope.error.message}`);
      }
      const retryAfterMs = envelope.error.details?.retryAfterMs;
      send(
        res,
        envelope.error.statusCode ?? 500,
        envelope,
        typeof retryAfterMs === 'number'
          ? { 'retry-after': String(Math.ceil(retryAfterMs / 1000)) }
          : {}
      );
      if (!req.complete) {
        // The body was not read (refused before or during reading): do not keep the connection.
        res.once('finish', () => req.destroy());
      }
    }
  }

  /**
   * Attributes a connection to `pluginId` at its first authenticated request, and refuses it when
   * the plugin already holds `maxConnectionsPerPlugin` connections (the connection is closed after
   * the `429`). A connection keeps its first owner.
   */
  private attribute(socket: Socket, pluginId: string, res: Http.ServerResponse) {
    if (this.socketOwners.has(socket)) return;
    const limit = this.options.maxConnectionsPerPlugin ?? MAX_CONNECTIONS_PER_PLUGIN;
    const open = this.connectionsByPlugin.get(pluginId) ?? 0;
    if (open >= limit) {
      res.setHeader('connection', 'close');
      throw new PlatformSdkError(
        'rate_limited',
        `plugin "${pluginId}" holds ${open} connections to the host API (limit ${limit})`,
        { details: { retryAfterMs: 100 } }
      );
    }
    this.socketOwners.set(socket, pluginId);
    this.connectionsByPlugin.set(pluginId, open + 1);
    socket.once('close', () => {
      const count = (this.connectionsByPlugin.get(pluginId) ?? 1) - 1;
      if (count > 0) this.connectionsByPlugin.set(pluginId, count);
      else this.connectionsByPlugin.delete(pluginId);
    });
  }

  /** Connections attributed to each plugin, for tests and diagnostics. */
  public connectionCounts() {
    return Object.fromEntries(this.connectionsByPlugin);
  }
}

/** Reads a JSON body of at most `maxBytes`. Fails with 413 as soon as the limit is passed. */
function readJson(req: Http.IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const tooLarge = () =>
      new PlatformSdkError('bad_request', `request body is larger than ${maxBytes} bytes`, {
        statusCode: 413,
      });
    if (Number(req.headers['content-length'] ?? 0) > maxBytes) {
      reject(tooLarge());
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(tooLarge());
        req.pause();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new PlatformSdkError('bad_request', 'request body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function send(
  res: Http.ServerResponse,
  statusCode: number,
  body: unknown,
  headers: Record<string, string> = {}
) {
  if (res.headersSent || res.destroyed) return;
  const payload = JSON.stringify(body ?? {});
  res.writeHead(statusCode, {
    ...headers,
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}
