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
import { SDK_HEADERS, type PluginManifest } from '@kbn/platform-sdk';
import { bearerValue, credentialsMatch, generateSecret } from './auth';
import { definePlugin } from './define_plugin';
import { runPlugin, type RunningPlugin } from './run_plugin';

const secret = generateSecret();

const manifest: PluginManifest = {
  id: 'httpPlugin',
  version: '0.0.1',
  protocol: 1,
  needs: { 'http.routes': '1.0', identity: '1.0' },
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

/** A minimal host API: answers identity_v1_getCurrentUser after checking secret and scope token. */
function startFakeHost(scopeToken: string) {
  const seen: Array<{ path?: string; authorization?: string; scope?: string }> = [];
  const server = Http.createServer((req, res) => {
    const presented = {
      path: req.url,
      authorization: req.headers.authorization,
      scope: req.headers[SDK_HEADERS.scope] as string | undefined,
    };
    seen.push(presented);
    req.resume();
    req.on('end', () => {
      const ok =
        credentialsMatch(bearerValue(presented.authorization), secret) &&
        credentialsMatch(presented.scope, scopeToken);
      res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          ok
            ? { user: { username: 'elastic' } }
            : { error: { code: 'unauthorized', message: 'unauthorized' } }
        )
      );
    });
  });
  return new Promise<{ url: string; server: Http.Server; seen: typeof seen }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server, seen })
    )
  );
}

describe('runPlugin (HTTP callback server)', () => {
  const scopeToken = generateSecret();
  const auth = { authorization: `Bearer ${secret}` };
  let plugin: RunningPlugin;
  let host: Awaited<ReturnType<typeof startFakeHost>>;
  let base: string;

  beforeAll(async () => {
    host = await startFakeHost(scopeToken);
    plugin = await runPlugin(definition, {
      env: { KBN_SDK_SECRET: secret, KBN_SDK_LISTEN_PORT: '0' },
      standalone: false,
    });
    base = `http://127.0.0.1:${plugin.port}`;
  });

  afterAll(async () => {
    await plugin.close();
    await new Promise((resolve) => host.server.close(resolve));
  });

  it('refuses to start without a strong secret', async () => {
    await expect(
      runPlugin(definition, { env: { KBN_SDK_SECRET: 'short' }, standalone: false })
    ).rejects.toThrow('KBN_SDK_SECRET is required (at least 32 characters)');
  });

  it('serves health without credentials and everything else only with the secret', async () => {
    expect(await (await fetch(`${base}/v1/health`)).json()).toMatchObject({
      status: 'ok',
      pluginId: 'httpPlugin',
      initialized: false,
    });
    const anonymous = await fetch(`${base}/v1/manifest`);
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toEqual({
      error: { code: 'unauthorized', message: 'unauthorized', statusCode: 401 },
    });
    expect(await (await fetch(`${base}/v1/manifest`, { headers: auth })).json()).toEqual(manifest);
  });

  it('authenticates before reading the body', async () => {
    const response = await fetch(`${base}/v1/init`, {
      method: 'POST',
      headers: { authorization: `Bearer ${generateSecret()}` },
      body: 'not json',
    });
    expect(response.status).toBe(401);
  });

  it('refuses bodies over the limit with 413', async () => {
    const response = await fetch(`${base}/v1/init`, {
      method: 'POST',
      headers: { ...auth, 'content-length': String(64 * 1024 * 1024) },
      body: 'x',
      duplex: 'half',
    } as RequestInit).catch((error) => error);
    // Either the server answers 413 from content-length, or it drops the lying connection.
    if (response instanceof Response) expect(response.status).toBe(413);
  });

  it('initializes, then serves a route that calls the host named in the envelope', async () => {
    const init = await fetch(`${base}/v1/init`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        pluginId: 'httpPlugin',
        protocol: 1,
        modules: { 'http.routes': '1.0', identity: '1.0' },
        config: {},
        host: {
          protocol: [1],
          modules: { 'http.routes': ['1.0'], identity: ['1.0'] },
          info: { kibanaVersion: '9.4.0', buildFlavor: 'traditional', dev: false, instanceId: 'i' },
        },
        logLevel: 'info',
      }),
    });
    expect(await init.json()).toEqual({ ok: true });

    const invoke = await fetch(`${base}/v1/http.routes@1/invoke`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        host: { url: host.url, protocol: 1 },
        scope: {
          id: 'abc',
          token: scopeToken,
          kind: 'request',
          deadline: Date.now() + 60_000,
          principal: { username: 'elastic', roles: [] },
          locale: 'en',
          elasticsearch: { mode: 'proxy' },
        },
        routeId: 'whoami',
        request: {
          method: 'get',
          path: '/api/http_plugin/whoami',
          params: {},
          query: {},
          body: null,
          headers: {},
        },
      }),
    });
    expect(invoke.status).toBe(200);
    expect(await invoke.json()).toEqual({
      response: { statusCode: 200, body: { user: { username: 'elastic' } } },
    });
    expect(host.seen).toEqual([
      {
        path: '/v1/identity@1/getCurrentUser',
        authorization: `Bearer ${secret}`,
        scope: scopeToken,
      },
    ]);
  });

  it('answers unknown paths with not_found', async () => {
    const response = await fetch(`${base}/v1/nope`, { headers: auth });
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe('not_found');
  });

  it('prints the manifest and exits with --print-manifest, before asking for a secret', async () => {
    const write = jest.spyOn(process.stdout, 'write').mockImplementation(((
      _text: string,
      done?: () => void
    ) => {
      setImmediate(() => done?.());
      return true;
    }) as never);
    const exit = jest.spyOn(process, 'exit').mockImplementation(((code: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    try {
      await expect(
        runPlugin(definition, { env: {}, argv: ['node', 'entry.js', '--print-manifest'] })
      ).rejects.toThrow('exit 0');
      expect(JSON.parse(String(write.mock.calls[0][0]))).toEqual(definition.manifest);
    } finally {
      write.mockRestore();
      exit.mockRestore();
    }
  });
});
