/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import Http from 'http';
import type { AddressInfo } from 'net';
import type { Logger } from '@kbn/logging';
import {
  HOST_OPERATIONS,
  PlatformSdkError,
  toErrorEnvelope,
  type HostOperationId,
} from '@kbn/platform-sdk';
import { bearerToken } from '@kbn/platform-sdk-node';
import type { HostApiDispatcher } from './dispatcher';

const MAX_BODY_BYTES = 32 * 1024 * 1024;

const ROUTES = new Map<string, HostOperationId>(
  Object.values(HOST_OPERATIONS).map((op) => [
    `${op.method} ${op.path}`,
    op.operationId as HostOperationId,
  ])
);

/**
 * The plugin to host API listener (HTTP + JSON). It is a plain Node server, separate from Kibana's
 * public HTTP server, bound to 127.0.0.1 on an ephemeral port by default.
 */
export class HostApiServer {
  private server?: Http.Server;
  private baseUrl?: string;

  constructor(
    private readonly dispatcher: HostApiDispatcher,
    private readonly logger: Logger,
    private readonly options: { host: string; port: number; publicUrl?: string; dev: boolean }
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
    // Keep-alive connections from plugin processes should not hold Kibana's shutdown.
    server.keepAliveTimeout = 5000;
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
    const operationId = ROUTES.get(`${req.method} ${path}`);
    try {
      if (!operationId) {
        throw new PlatformSdkError('not_found', `no operation for ${req.method} ${path}`);
      }
      const body = req.method === 'POST' ? await readJson(req) : undefined;
      const result = await this.dispatcher.dispatch(
        operationId,
        body as any,
        bearerToken(req.headers.authorization),
        controller.signal
      );
      send(res, 200, result);
    } catch (error) {
      const envelope = toErrorEnvelope(error, { includeStack: this.options.dev });
      if (envelope.error.code === 'internal_error') {
        this.logger.error(`host API ${operationId ?? path} failed: ${envelope.error.message}`);
      }
      send(res, envelope.error.statusCode ?? 500, envelope);
    }
  }
}

function readJson(req: Http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new PlatformSdkError('bad_request', 'request body too large'));
        req.destroy();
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

function send(res: Http.ServerResponse, statusCode: number, body: unknown) {
  if (res.headersSent || res.destroyed) return;
  const payload = JSON.stringify(body ?? {});
  res.writeHead(statusCode, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}
