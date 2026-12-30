/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { errors } from '@elastic/elasticsearch';
import {
  PlatformSdkError,
  definePlugin,
  type HostOperationId,
  type HttpRoutesInvokeRequest,
  type LogRecord,
  type PluginInitRequest,
  type PluginManifest,
  type RequestScope,
} from '@kbn/platform-sdk';
import type { HostCallOptions, HostTransport } from './host_transport';
import { PluginRuntime } from './runtime';
import { generateSecret, signToken } from './token';

const secret = generateSecret();

const manifest: PluginManifest = {
  id: 'testPlugin',
  version: '1.2.3',
  protocol: 1,
  needs: { 'http.routes': 1, elasticsearch: 1, identity: 1, logging: 1 },
  contributes: {
    routes: [
      {
        id: 'echo',
        method: 'post',
        path: '/api/test/echo',
        security: { authz: { enabled: false, reason: 'test' } },
      },
      {
        id: 'simulate',
        method: 'post',
        path: '/api/test/simulate',
        security: { authz: { enabled: false, reason: 'test' } },
      },
      {
        id: 'stash',
        method: 'get',
        path: '/api/test/stash',
        security: { authz: { enabled: false, reason: 'test' } },
      },
      {
        id: 'slow',
        method: 'get',
        path: '/api/test/slow',
        security: { authz: { enabled: false, reason: 'test' } },
      },
      {
        id: 'license',
        method: 'get',
        path: '/api/test/license',
        security: { authz: { enabled: false, reason: 'test' } },
      },
    ],
  },
};

let stashedScope: RequestScope | undefined;

const definition = definePlugin<{ greeting: string }>({
  manifest,
  setup(sdk) {
    return {
      routes: {
        echo: {
          validate: {
            body: {
              validate(value: unknown, _context?: unknown, namespace?: string) {
                if (typeof (value as any)?.name !== 'string') {
                  throw new Error(`[${namespace}.name]: expected value of type [string]`);
                }
                return value as { name: string };
              },
            },
          },
          handler: async (request, scope, response) =>
            response.ok({
              body: {
                hello: request.body.name,
                greeting: sdk.config.get().greeting,
                principal: scope.principal,
                space: scope.space,
              },
            }),
        },
        simulate: async (request, scope, response) => {
          try {
            const result = await scope.elasticsearch.asCurrentUser.ingest.simulate({
              pipeline: { processors: [] },
              docs: [{ _source: request.body }],
            });
            return response.ok({ body: result });
          } catch (error) {
            if (error instanceof errors.ResponseError) {
              return response.customError({
                statusCode: error.statusCode!,
                body: { message: error.body?.error?.reason ?? error.message },
              });
            }
            throw error;
          }
        },
        stash: async (_request, scope, response) => {
          stashedScope = scope;
          return response.ok({ body: { user: await scope.identity.getCurrentUser() } });
        },
        slow: async (_request, scope, response) => {
          await scope.identity.getCurrentUser();
          return response.ok();
        },
        license: async (_request, _scope, response) => {
          // licensing is not in needs
          return response.ok({ body: await sdk.licensing.getLicense() });
        },
      },
    };
  },
});

class FakeTransport implements HostTransport {
  public calls: Array<{ operationId: string; body: any; options: HostCallOptions }> = [];
  public handlers: Partial<Record<HostOperationId, (body: any, options: HostCallOptions) => any>> =
    {};

  async call(operationId: HostOperationId, body: any, options: HostCallOptions): Promise<any> {
    this.calls.push({ operationId, body, options });
    const handler = this.handlers[operationId];
    if (!handler) throw new Error(`no fake for ${operationId}`);
    return handler(body, options);
  }
}

const initRequest: PluginInitRequest = {
  pluginId: 'testPlugin',
  protocol: 1,
  modules: { 'http.routes': 1, elasticsearch: 1, identity: 1, logging: 1 },
  config: { greeting: 'hi' },
  host: {
    url: 'http://127.0.0.1:1',
    protocol: [1],
    modules: {},
    info: { kibanaVersion: '9.4.0', buildFlavor: 'traditional', dev: true },
  },
};

function invoke(routeId: string, body: unknown = null, scopeId = 'scope-1') {
  const request: HttpRoutesInvokeRequest = {
    routeId,
    request: { method: 'post', path: '/x', params: {}, query: {}, body, headers: {} },
    scope: { id: scopeId, elasticsearch: { mode: 'proxy' } },
  };
  const token = signToken(
    { pluginId: 'testPlugin', scopeId, principal: { username: 'elastic' }, space: 'default' },
    secret
  );
  return { request, token };
}

describe('PluginRuntime', () => {
  let transport: FakeTransport;
  let runtime: PluginRuntime;
  let logs: LogRecord[];

  beforeEach(async () => {
    transport = new FakeTransport();
    logs = [];
    runtime = new PluginRuntime({
      definition,
      secret,
      transport,
      logSink: (record) => logs.push(record),
    });
    await runtime.init(initRequest, signToken({ pluginId: 'testPlugin' }, secret));
  });

  it('reports health and manifest', () => {
    expect(runtime.health()).toEqual({
      status: 'ok',
      pluginId: 'testPlugin',
      version: '1.2.3',
      protocol: 1,
      initialized: true,
    });
    expect(runtime.manifest()).toBe(manifest);
  });

  it('serves a route with config, principal and space', async () => {
    const { request, token } = invoke('echo', { name: 'grok' });
    expect(await runtime.invokeRoute(request, token)).toEqual({
      response: {
        statusCode: 200,
        body: { hello: 'grok', greeting: 'hi', principal: { username: 'elastic' }, space: 'default' },
      },
    });
    expect(runtime.openScopeCount).toBe(0);
  });

  it('turns validation errors into Kibana-style 400 responses', async () => {
    const { request, token } = invoke('echo', { name: 1 });
    expect(await runtime.invokeRoute(request, token)).toEqual({
      response: { statusCode: 400, body: '[request body.name]: expected value of type [string]' },
    });
  });

  it('proxies the official ES client through elasticsearch_v1_request with the scope token', async () => {
    transport.handlers.elasticsearch_v1_request = () => ({
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: { docs: [{ doc: { _source: { a: 1 } } }] },
    });
    const { request, token } = invoke('simulate', { a: 1 });
    const result = await runtime.invokeRoute(request, token);
    expect(result.response).toEqual({
      statusCode: 200,
      body: { docs: [{ doc: { _source: { a: 1 } } }] },
    });
    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0].body).toEqual({
      as: 'currentUser',
      method: 'POST',
      path: '/_ingest/pipeline/_simulate',
      body: { pipeline: { processors: [] }, docs: [{ _source: { a: 1 } }] },
    });
    expect(transport.calls[0].options.token).toBe(token);
  });

  it('surfaces Elasticsearch errors as the client ResponseError, unchanged', async () => {
    transport.handlers.elasticsearch_v1_request = () => ({
      statusCode: 400,
      headers: { 'content-type': 'application/json' },
      body: { error: { type: 'parse_exception', reason: 'bad pipeline' }, status: 400 },
    });
    const { request, token } = invoke('simulate', {});
    expect((await runtime.invokeRoute(request, token)).response).toEqual({
      statusCode: 400,
      body: { message: 'bad pipeline' },
    });
  });

  it('fails calls made with a scope after the handler returned (scope_closed)', async () => {
    transport.handlers.identity_v1_getCurrentUser = () => ({ user: null });
    const { request, token } = invoke('stash');
    await runtime.invokeRoute(request, token);
    expect(stashedScope).toBeDefined();
    expect(stashedScope!.signal.aborted).toBe(true);
    await expect(stashedScope!.identity.getCurrentUser()).rejects.toMatchObject({
      code: 'scope_closed',
    });
    await expect(stashedScope!.elasticsearch.asCurrentUser.info()).rejects.toMatchObject({
      code: 'scope_closed',
    });
  });

  it('aborts in-flight host calls when the callback is aborted', async () => {
    let seenSignal: AbortSignal | undefined;
    transport.handlers.identity_v1_getCurrentUser = (_body, options) =>
      new Promise((_resolve, reject) => {
        seenSignal = options.signal;
        options.signal!.addEventListener('abort', () =>
          reject(new PlatformSdkError('aborted', 'aborted'))
        );
      });
    const controller = new AbortController();
    const { request, token } = invoke('slow');
    const pending = runtime.invokeRoute(request, token, controller.signal);
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(seenSignal?.aborted).toBe(true);
    expect(runtime.openScopeCount).toBe(0);
  });

  it('refuses host calls for modules not in needs', async () => {
    const { request, token } = invoke('license');
    await expect(runtime.invokeRoute(request, token)).rejects.toMatchObject({
      code: 'forbidden',
      message: 'module "licensing" is not listed in the manifest "needs"',
    });
    expect(transport.calls).toHaveLength(0);
  });

  it('rejects tokens whose scope does not match the envelope, and plugin tokens', async () => {
    const { request } = invoke('echo', { name: 'x' }, 'scope-a');
    const other = signToken({ pluginId: 'testPlugin', scopeId: 'scope-b' }, secret);
    await expect(runtime.invokeRoute(request, other)).rejects.toMatchObject({
      code: 'unauthorized',
    });
    await expect(
      runtime.invokeRoute(request, signToken({ pluginId: 'testPlugin' }, secret))
    ).rejects.toMatchObject({ code: 'unauthorized', message: 'a scope token is required' });
  });

  it('rejects unknown route ids', async () => {
    const { request, token } = invoke('nope');
    await expect(runtime.invokeRoute(request, token)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('fails init when implementations do not match the manifest', async () => {
    const broken = new PluginRuntime({
      definition: definePlugin({ manifest, setup: () => ({ routes: { echo: async (r, s, res) => res.ok() } }) }),
      secret,
      transport,
      logSink: () => {},
    });
    await expect(
      broken.init(initRequest, signToken({ pluginId: 'testPlugin' }, secret))
    ).rejects.toThrow('missing: [simulate, stash, slow, license]');
  });

  it('fails init when the host offers other majors', async () => {
    const fresh = new PluginRuntime({ definition, secret, transport, logSink: () => {} });
    await expect(
      fresh.init(
        { ...initRequest, modules: { ...initRequest.modules, elasticsearch: 2 } },
        signToken({ pluginId: 'testPlugin' }, secret)
      )
    ).rejects.toMatchObject({ code: 'incompatible' });
  });
});
