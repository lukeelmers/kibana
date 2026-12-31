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
import {
  PLUGIN_OPERATIONS,
  PROTOCOL_VERSION,
  PlatformSdkError,
  SDK_ENV,
  SDK_HEADERS,
  toErrorEnvelope,
  type PluginOperationId,
  type ReadyLine,
} from '@kbn/platform-sdk';
import { bearerValue } from './auth';
import type { PluginDefinition } from './define_plugin';
import { HttpHostTransport } from './host_transport';
import { stdoutLogSink } from './logger';
import { PluginRuntime } from './runtime';

/**
 * Largest callback body this server reads. A route callback carries the end user's body, which
 * Kibana already limited to the route's `options.body.maxBytes` (1 MiB by default).
 */
const MAX_BODY_BYTES = 32 * 1024 * 1024;

/** Time a shutdown may take before the process exits anyway. */
const SHUTDOWN_GRACE_MS = 5000;

const ROUTES = new Map<string, PluginOperationId>(
  Object.values(PLUGIN_OPERATIONS).map((op) => [`${op.method} ${op.path}`, op.operationId])
);

export interface RunPluginOptions {
  /** Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Print the readiness line and install signal handlers. Defaults to `true`. */
  standalone?: boolean;
  /** Defaults to `process.argv`. With `--print-manifest`, prints the manifest and exits. */
  argv?: readonly string[];
}

export interface RunningPlugin {
  runtime: PluginRuntime;
  port: number;
  close(): Promise<void>;
}

function readBody(req: Http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > MAX_BODY_BYTES) {
      reject(new PlatformSdkError('bad_request', 'request body too large', { statusCode: 413 }));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new PlatformSdkError('bad_request', 'request body too large', { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(text ? JSON.parse(text) : undefined);
      } catch {
        reject(new PlatformSdkError('bad_request', 'request body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: Http.ServerResponse, statusCode: number, body: unknown) {
  if (res.headersSent || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

/** Prints the manifest as JSON on stdout and exits, for release builds. */
export const PRINT_MANIFEST_FLAG = '--print-manifest';

/**
 * Process entry for a plugin running out of process. Starts the callback server
 * (`spec/plugin.openapi.yaml`), prints the readiness line, and handles shutdown:
 * SIGTERM and SIGINT close the server; with `KBN_SDK_PARENT_WATCH=stdin` the process also exits when
 * stdin closes, which happens when the parent process dies.
 */
export async function runPlugin(
  definition: PluginDefinition<any>,
  { env = process.env, standalone = true, argv = process.argv }: RunPluginOptions = {}
): Promise<RunningPlugin> {
  if (standalone && argv.includes(PRINT_MANIFEST_FLAG)) {
    // Release builds write the artifact's manifest file with this (the file Kibana reads at start
    // through `manifestPath`): `node <entry> --print-manifest > manifest.json`.
    // Exit only once the text is flushed: writes to a pipe are asynchronous, so exiting right away
    // would cut a manifest larger than the pipe buffer.
    await new Promise<void>((resolve) =>
      process.stdout.write(`${JSON.stringify(definition.manifest, null, 2)}\n`, () => resolve())
    );
    process.exit(0);
  }
  const secret = env[SDK_ENV.secret];
  if (!secret || secret.length < 32) {
    throw new Error(`${SDK_ENV.secret} is required (at least 32 characters)`);
  }
  const pluginId = definition.manifest.id;
  const transport = new HttpHostTransport(secret);
  const runtime = new PluginRuntime({
    definition,
    secret,
    transport,
    logSink: stdoutLogSink,
    // Kibana sets `stdout` for processes it spawns. Unset: follow `stdoutCaptured` from init.
    logToHost:
      env[SDK_ENV.logTransport] === 'host'
        ? true
        : env[SDK_ENV.logTransport] === 'stdout'
          ? false
          : undefined,
  });

  const server = Http.createServer(async (req, res) => {
    // Aborts the callback when the host closes the connection before we answered.
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });

    const path = (req.url ?? '/').split('?')[0];
    const operationId = ROUTES.get(`${req.method} ${path}`);
    let body: any;
    try {
      if (!operationId) {
        throw new PlatformSdkError('not_found', `no operation for ${req.method} ${path}`);
      }
      // Authenticate from the headers before reading any body.
      if (PLUGIN_OPERATIONS[operationId].auth !== 'none') {
        runtime.authenticate(bearerValue(req.headers[SDK_HEADERS.authorization]));
      }
      body = req.method === 'POST' ? await readBody(req) : undefined;
      sendJson(res, 200, await runtime.handle(operationId, body as any, controller.signal));
    } catch (error) {
      const authenticated = !(error instanceof PlatformSdkError && error.code === 'unauthorized');
      const envelope = toErrorEnvelope(error, {
        includeStack: authenticated && runtime.includeStacksFor(body?.host?.instanceId),
      });
      if (envelope.error.code === 'internal_error') {
        runtime.logger.error(error instanceof Error ? error : String(error), { path });
      }
      sendJson(res, envelope.error.statusCode ?? 500, envelope);
    }
  });

  const listenHost = env[SDK_ENV.listenHost] ?? '127.0.0.1';
  const listenPort = Number(env[SDK_ENV.listenPort] ?? 0);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(listenPort, listenHost, () => resolve());
  });
  const port = (server.address() as AddressInfo).port;

  let closing: Promise<void> | undefined;
  const close = () => {
    if (!closing) {
      closing = new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
        transport.destroy();
      });
    }
    return closing;
  };

  if (standalone) {
    const shutdown = (reason: string) => {
      runtime.logger.info(`shutting down (${reason})`);
      close().then(() => process.exit(0));
      // Do not hang forever on stuck connections.
      setTimeout(() => process.exit(0), SHUTDOWN_GRACE_MS).unref();
    };
    process.once('SIGTERM', () => shutdown('SIGTERM'));
    process.once('SIGINT', () => shutdown('SIGINT'));
    if (env[SDK_ENV.parentWatch] === 'stdin') {
      process.stdin.on('end', () => shutdown('parent closed stdin'));
      process.stdin.on('close', () => shutdown('parent closed stdin'));
      process.stdin.resume();
    }
    const ready: ReadyLine = { type: 'ready', pluginId, protocol: PROTOCOL_VERSION, port };
    process.stdout.write(JSON.stringify(ready) + '\n');
  }

  return { runtime, port, close };
}
