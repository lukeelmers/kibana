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
import { definePlugin, type PluginManifest } from '@kbn/platform-sdk';
import { runPlugin, type RunningPlugin } from './run_plugin';
import { bearerToken, generateSecret, signToken, verifyToken } from './token';

const secret = generateSecret();

const manifest: PluginManifest = {
  id: 'httpPlugin',
  version: '0.0.1',
  protocol: 1,
  needs: { 'http.routes': 1, identity: 1 },
  contributes: {
    routes: [
      {
        id: 'whoami',
        method: 'get',
        path: '/api/http_plugin/whoami',
        security: { authz: { enabled: false, reason: 'test' } },
      },
    ],
  },
};

const definition = definePlugin({
  manifest,
  setup: () => ({
    routes: {
      whoami: async (_request, scope, response) =>
        response.ok({ body: { user: await scope.identity.getCurrentUser() } }),
    },
  }),
});

/** A minimal host API: answers identity_v1_getCurrentUser after verifying the scope token. */
function startFakeHost() {
  const seenTokens: string[] = [];
  const server = Http.createServer((req, res) => {
    const token = bearerToken(req.headers.authorization)!;
    seenTokens.push(token);
    const claims = verifyToken(token, secret, { pluginId: 'httpPlugin', scope: 'required' });
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ user: { username: claims.principal?.username } }));
    });
  });
  return new Promise<{ url: string; server: Http.Server; seenTokens: string[] }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        server,
        seenTokens,
      })
    )
  );
}

describe('runPlugin (HTTP callback server)', () => {
  let plugin: RunningPlugin;
  let host: Awaited<ReturnType<typeof startFakeHost>>;
  let base: string;

  beforeAll(async () => {
    host = await startFakeHost();
    plugin = await runPlugin(definition, {
      env: { KBN_SDK_SECRET: secret },
      standalone: false,
    });
    base = `http://127.0.0.1:${plugin.port}`;
  });

  afterAll(async () => {
    await plugin.close();
    await new Promise((resolve) => host.server.close(resolve));
  });

  it('serves health and manifest without a token', async () => {
    expect(await (await fetch(`${base}/v1/health`)).json()).toMatchObject({
      status: 'ok',
      pluginId: 'httpPlugin',
      initialized: false,
    });
    expect(await (await fetch(`${base}/v1/manifest`)).json()).toEqual(manifest);
  });

  it('rejects init without a token with an error envelope', async () => {
    const response = await fetch(`${base}/v1/init`, { method: 'POST', body: '{}' });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: { code: 'unauthorized', message: 'missing bearer token', statusCode: 401 },
    });
  });

  it('initializes, then serves a route that calls back into the host with the scope token', async () => {
    const init = await fetch(`${base}/v1/init`, {
      method: 'POST',
      headers: { authorization: `Bearer ${signToken({ pluginId: 'httpPlugin' }, secret)}` },
      body: JSON.stringify({
        pluginId: 'httpPlugin',
        protocol: 1,
        modules: { 'http.routes': 1, identity: 1 },
        config: {},
        host: {
          url: host.url,
          protocol: [1],
          modules: { 'http.routes': [1], identity: [1] },
          info: { kibanaVersion: '9.4.0', buildFlavor: 'traditional', dev: false },
        },
      }),
    });
    expect(await init.json()).toEqual({ ok: true });

    const scopeToken = signToken(
      { pluginId: 'httpPlugin', scopeId: 'abc', principal: { username: 'elastic' } },
      secret
    );
    const invoke = await fetch(`${base}/v1/http.routes@1/invoke`, {
      method: 'POST',
      headers: { authorization: `Bearer ${scopeToken}` },
      body: JSON.stringify({
        routeId: 'whoami',
        request: { method: 'get', path: '/api/http_plugin/whoami', params: {}, query: {}, body: null, headers: {} },
        scope: { id: 'abc', elasticsearch: { mode: 'proxy' } },
      }),
    });
    expect(invoke.status).toBe(200);
    expect(await invoke.json()).toEqual({
      response: { statusCode: 200, body: { user: { username: 'elastic' } } },
    });
    expect(host.seenTokens).toEqual([scopeToken]);
  });

  it('answers unknown paths with not_found', async () => {
    const response = await fetch(`${base}/v1/nope`);
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe('not_found');
  });
});
