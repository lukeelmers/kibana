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
  toErrorEnvelope,
  type LogRecord,
  type PluginDefinition,
  type ReadyLine,
} from '@kbn/platform-sdk';
import { HttpHostTransport } from './host_transport';
import { stdoutLogSink, type LogSink } from './logger';
import { PluginRuntime } from './runtime';
import { bearerToken, signToken } from './token';

/** Largest JSON body the callback server accepts (Kibana's own default route limit is 1 MiB). */
const MAX_BODY_BYTES = 32 * 1024 * 1024;

export interface RunPluginOptions {
  /** Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Print the readiness line and install signal handlers. Defaults to `true`. */
  standalone?: boolean;
}

export interface RunningPlugin {
  runtime: PluginRuntime;
  port: number;
  close(): Promise<void>;
}

function readBody(req: Http.IncomingMessage): Promise<unknown> {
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
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(text));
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

/** Sends log records to the host with `logging_v1_write`, batched every 100 ms. */
function createHostLogSink(transport: HttpHostTransport, pluginId: string, secret: string): LogSink {
  let buffer: LogRecord[] = [];
  let timer: NodeJS.Timeout | undefined;
  const flush = () => {
    timer = undefined;
    const records = buffer;
    buffer = [];
    const token = signToken({ pluginId }, secret, { ttlSeconds: 60 });
    transport.call('logging_v1_write', { records }, { token }).catch((error) => {
      // The host is unreachable: fall back to stdout so records are not lost silently.
      for (const record of records) stdoutLogSink(record);
      stdoutLogSink({
        '@timestamp': new Date().toISOString(),
        level: 'warn',
        message: `could not send logs to the host: ${error.message}`,
      });
    });
  };
  return (record) => {
    buffer.push(record);
    if (!timer) {
      timer = setTimeout(flush, 100);
      timer.unref();
    }
  };
}

/**
 * Process entry for a plugin running out of process. Starts the callback server
 * (`spec/plugin.openapi.yaml`), prints the readiness line, and handles shutdown:
 * SIGTERM and SIGINT close the server; with `KBN_SDK_PARENT_WATCH=stdin` the process also exits when
 * stdin closes, which happens when the parent process dies.
 */
export async function runPlugin(
  definition: PluginDefinition<any>,
  { env = process.env, standalone = true }: RunPluginOptions = {}
): Promise<RunningPlugin> {
  const secret = env[SDK_ENV.secret];
  if (!secret) {
    throw new Error(`${SDK_ENV.secret} is required`);
  }
  const transport = new HttpHostTransport(env[SDK_ENV.hostUrl]);
  const pluginId = definition.manifest.id;
  const logSink =
    env[SDK_ENV.logTransport] === 'host'
      ? createHostLogSink(transport, pluginId, secret)
      : stdoutLogSink;

  const runtime = new PluginRuntime({
    definition,
    secret,
    transport,
    logSink,
    onHostUrl: (url) => transport.setBaseUrl(url),
  });

  const server = Http.createServer(async (req, res) => {
    // Aborts the callback when Kibana closes the connection before we answered.
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });

    const method = req.method ?? 'GET';
    const path = (req.url ?? '/').split('?')[0];
    try {
      const token = bearerToken(req.headers.authorization);
      const requireToken = () => {
        if (!token) throw new PlatformSdkError('unauthorized', 'missing bearer token');
        return token;
      };

      if (method === PLUGIN_OPERATIONS.plugin_getHealth.method && path === PLUGIN_OPERATIONS.plugin_getHealth.path) {
        sendJson(res, 200, runtime.health());
      } else if (
        method === PLUGIN_OPERATIONS.plugin_getManifest.method &&
        path === PLUGIN_OPERATIONS.plugin_getManifest.path
      ) {
        sendJson(res, 200, runtime.manifest());
      } else if (method === PLUGIN_OPERATIONS.plugin_init.method && path === PLUGIN_OPERATIONS.plugin_init.path) {
        const body = (await readBody(req)) as any;
        sendJson(res, 200, await runtime.init(body, requireToken()));
      } else if (
        method === PLUGIN_OPERATIONS.http_routes_v1_invoke.method &&
        path === PLUGIN_OPERATIONS.http_routes_v1_invoke.path
      ) {
        const body = (await readBody(req)) as any;
        sendJson(res, 200, await runtime.invokeRoute(body, requireToken(), controller.signal));
      } else {
        throw new PlatformSdkError('not_found', `no operation for ${method} ${path}`);
      }
    } catch (error) {
      const envelope = toErrorEnvelope(error, { includeStack: runtime.includeStacks });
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
      });
    }
    return closing;
  };

  if (standalone) {
    const shutdown = (reason: string) => {
      runtime.logger.info(`shutting down (${reason})`);
      close().then(() => process.exit(0));
      // Do not hang forever on stuck connections.
      setTimeout(() => process.exit(0), 5000).unref();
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
