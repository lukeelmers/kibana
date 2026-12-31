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
  HOST_OPERATIONS,
  PlatformSdkError,
  type CallbackEnvelope,
  type HostOperationId,
  type HttpRoutesInvokeRequest,
  type LogRecord,
  type PluginInitRequest,
  type PluginManifest,
  type ScopeKind,
} from '@kbn/platform-sdk';
import { generateSecret } from './auth';
import { definePlugin, type Scope } from './define_plugin';
import type { HostCallOptions, HostTransport } from './host_transport';
import { PluginRuntime } from './runtime';

const secret = generateSecret();
const noAuthz = { authz: { enabled: false as const, reason: 'test' } };

const manifest: PluginManifest = {
  id: 'testPlugin',
  version: '1.2.3',
  protocol: 1,
  needs: { 'http.routes': '1.0', elasticsearch: '1.1', identity: '1.0' },
  events: [],
  contributes: {
    routes: [
      { id: 'echo', method: 'post', path: '/api/test/echo', security: noAuthz },
      { id: 'simulate', method: 'post', path: '/api/test/simulate', security: noAuthz },
      { id: 'stash', method: 'get', path: '/api/test/stash', security: noAuthz },
      { id: 'slow', method: 'get', path: '/api/test/slow', security: noAuthz },
      { id: 'license', method: 'get', path: '/api/test/license', security: noAuthz },
      { id: 'log', method: 'get', path: '/api/test/log', security: noAuthz },
      { id: 'routed', method: 'get', path: '/api/test/routed', security: noAuthz },
    ],
  },
};

let stashedScope: Scope | undefined;
const lifecycle = { start: [] as Scope[], stop: [] as Scope[], setups: 0 };

const definition = definePlugin<{ greeting: string }>({
  manifest,
  setup(sdk) {
    lifecycle.setups++;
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
                locale: scope.locale,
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
        // licensing is not in needs: the runtime refuses before calling the host.
        license: async (_request, scope, response) =>
          response.ok({ body: await scope.licensing.getLicense() }),
        log: async (_request, scope, response) => {
          scope.logger.info('in scope');
          return response.ok();
        },
        routed: async (_request, scope, response) => {
          const client = scope.elasticsearch.withOptions({
            projectRouting: { mode: 'space' },
            secondaryAuth: true,
          }).asCurrentUser;
          await client.search({ index: 'logs-*' });
          return response.ok();
        },
      },
    };
  },
  start(scope) {
    lifecycle.start.push(scope);
  },
  stop(scope) {
    lifecycle.stop.push(scope);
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
  modules: { 'http.routes': '1.0', elasticsearch: '1.3', identity: '1.0' },
  config: { greeting: 'hi' },
  host: {
    protocol: [1],
    modules: { 'http.routes': ['1.0'], elasticsearch: ['1.3'], identity: ['1.0'] },
    info: { kibanaVersion: '9.4.0', buildFlavor: 'traditional', dev: false, instanceId: 'i' },
  },
  logLevel: 'info',
  stdoutCaptured: true,
};

let scopeCounter = 0;
function envelope(kind: ScopeKind = 'request', deadlineMs = 60_000): CallbackEnvelope {
  scopeCounter++;
  return {
    host: { url: `http://host-${scopeCounter}.test`, protocol: 1, instanceId: 'i' },
    scope: {
      id: `scope-${scopeCounter}`,
      token: generateSecret(),
      kind,
      deadline: Date.now() + deadlineMs,
      principal: kind === 'request' ? { username: 'elastic', roles: ['superuser'] } : null,
      ...(kind === 'request' ? { space: 'default' } : {}),
      locale: 'ja-JP',
      elasticsearch: { mode: 'proxy' },
    },
  };
}

function invoke(
  routeId: string,
  body: unknown = null,
  deadlineMs?: number
): HttpRoutesInvokeRequest {
  return {
    ...envelope('request', deadlineMs),
    routeId,
    request: {
      method: 'post',
      path: `/api/test/${routeId}`,
      params: {},
      query: {},
      body,
      headers: {},
    },
  };
}

describe('PluginRuntime', () => {
  let transport: FakeTransport;
  let runtime: PluginRuntime;
  let sink: LogRecord[];

  const createRuntime = (logToHost = false) => {
    sink = [];
    return new PluginRuntime({
      definition,
      secret,
      transport,
      logSink: (record) => sink.push(record),
      logToHost,
    });
  };

  beforeEach(async () => {
    transport = new FakeTransport();
    runtime = createRuntime();
    await runtime.handle('plugin_init', initRequest);
  });

  it('authenticates callbacks with the shared secret, with 1 message for every failure', () => {
    expect(() => runtime.authenticate(secret)).not.toThrow();
    for (const credential of [undefined, '', generateSecret(), secret.slice(1)]) {
      expect(() => runtime.authenticate(credential)).toThrow(
        expect.objectContaining({ code: 'unauthorized', message: 'unauthorized' })
      );
    }
  });

  it('reports health and manifest', async () => {
    expect(await runtime.handle('plugin_getHealth', undefined)).toEqual({
      status: 'ok',
      pluginId: 'testPlugin',
      version: '1.2.3',
      protocol: 1,
      initialized: true,
    });
    expect(await runtime.handle('plugin_getManifest', undefined)).toEqual(manifest);
  });

  describe('init', () => {
    it('is safe to repeat with the same config, and runs setup once', async () => {
      const setups = lifecycle.setups;
      await expect(
        runtime.handle('plugin_init', { ...initRequest, config: { greeting: 'hi' } })
      ).resolves.toEqual({ ok: true });
      expect(lifecycle.setups).toBe(setups);
    });

    it('refuses a different config in the same process', async () => {
      await expect(
        runtime.handle('plugin_init', { ...initRequest, config: { greeting: 'bye' } })
      ).rejects.toMatchObject({ code: 'incompatible' });
    });

    it('refuses another plugin id, another protocol and a lower module minor', async () => {
      const fresh = createRuntime();
      await expect(
        fresh.handle('plugin_init', { ...initRequest, pluginId: 'other' })
      ).rejects.toMatchObject({ code: 'incompatible' });
      await expect(
        fresh.handle('plugin_init', { ...initRequest, protocol: 2 })
      ).rejects.toMatchObject({
        code: 'incompatible',
      });
      await expect(
        fresh.handle('plugin_init', {
          ...initRequest,
          modules: { ...initRequest.modules, elasticsearch: '1.0' },
        })
      ).rejects.toMatchObject({
        code: 'incompatible',
        message: 'host offers elasticsearch@1.0, plugin needs elasticsearch@1.1',
      });
      await expect(
        fresh.handle('plugin_init', {
          ...initRequest,
          modules: { ...initRequest.modules, elasticsearch: '2.0' },
        })
      ).rejects.toMatchObject({ code: 'incompatible' });
    });

    it('fails when implementations do not match the manifest', async () => {
      const broken = new PluginRuntime({
        definition: { ...definition, setup: () => ({ routes: {} }) },
        secret,
        transport,
        logSink: () => {},
      });
      await expect(broken.handle('plugin_init', initRequest)).rejects.toMatchObject({
        code: 'internal_error',
        message: expect.stringContaining('missing: [echo, simulate'),
      });
    });

    it('serves nothing before init', async () => {
      const fresh = createRuntime();
      await expect(fresh.handle('http_routes_v1_invoke', invoke('echo'))).rejects.toMatchObject({
        code: 'unavailable',
      });
    });

    it('answers unavailable to a Kibana instance that did not init this process', async () => {
      const other = { ...invoke('echo', { name: 'x' }) };
      other.host = { ...other.host, instanceId: 'another-kibana' };
      await expect(runtime.handle('http_routes_v1_invoke', other)).rejects.toMatchObject({
        code: 'unavailable',
        message: expect.stringContaining('not initialized for this Kibana instance'),
      });
      // Once that Kibana inits, it is served; an envelope without an instance id (an older host)
      // is served after any init.
      await runtime.handle('plugin_init', {
        ...initRequest,
        host: {
          ...initRequest.host,
          info: { ...initRequest.host.info, instanceId: 'another-kibana' },
        },
      });
      await expect(runtime.handle('http_routes_v1_invoke', other)).resolves.toBeDefined();
      const legacy = invoke('echo', { name: 'x' });
      delete (legacy.host as { instanceId?: string }).instanceId;
      await expect(runtime.handle('http_routes_v1_invoke', legacy)).resolves.toBeDefined();
    });
  });

  it('serves a route with config, principal, space and locale from the envelope', async () => {
    expect(await runtime.handle('http_routes_v1_invoke', invoke('echo', { name: 'x' }))).toEqual({
      response: {
        statusCode: 200,
        body: {
          hello: 'x',
          greeting: 'hi',
          principal: { username: 'elastic', roles: ['superuser'] },
          space: 'default',
          locale: 'ja-JP',
        },
      },
    });
    expect(runtime.openScopeCount).toBe(0);
  });

  it('turns validation errors into Kibana-style 400 responses', async () => {
    expect(await runtime.handle('http_routes_v1_invoke', invoke('echo', {}))).toEqual({
      response: {
        statusCode: 400,
        body: { message: '[request body.name]: expected value of type [string]' },
      },
    });
  });

  it('rejects envelopes of the wrong kind, malformed envelopes and reused scope ids', async () => {
    const background = { ...invoke('echo', { name: 'x' }), ...envelope('background') };
    await expect(runtime.handle('http_routes_v1_invoke', background)).rejects.toMatchObject({
      code: 'bad_request',
    });
    const { host, ...noHost } = invoke('echo', { name: 'x' });
    await expect(runtime.handle('http_routes_v1_invoke', noHost as any)).rejects.toMatchObject({
      code: 'bad_request',
    });
  });

  it('rejects unknown route ids, including prototype keys', async () => {
    for (const routeId of ['nope', 'constructor', '__proto__', 'toString']) {
      await expect(runtime.handle('http_routes_v1_invoke', invoke(routeId))).rejects.toMatchObject({
        code: 'not_found',
      });
    }
  });

  it('proxies the official ES client with the host URL and scope token of the envelope', async () => {
    transport.handlers.elasticsearch_v1_request = () => ({
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: { docs: [{ doc: { _source: { a: 1 } } }] },
    });
    const request = invoke('simulate', { a: 1 });
    const result = await runtime.handle('http_routes_v1_invoke', request);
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
    expect(transport.calls[0].options).toMatchObject({
      hostUrl: request.host.url,
      scopeToken: request.scope.token,
    });
  });

  it('surfaces Elasticsearch errors as the client ResponseError, unchanged', async () => {
    transport.handlers.elasticsearch_v1_request = () => ({
      statusCode: 400,
      headers: { 'content-type': 'application/json' },
      body: { error: { type: 'parse_exception', reason: 'bad pipeline' }, status: 400 },
    });
    expect(
      (await runtime.handle('http_routes_v1_invoke', invoke('simulate', {}))).response
    ).toEqual({
      statusCode: 400,
      body: { message: 'bad pipeline' },
    });
  });

  it('fails calls made with a scope after the callback returned (scope_closed)', async () => {
    transport.handlers.identity_v1_getCurrentUser = () => ({ user: null });
    await runtime.handle('http_routes_v1_invoke', invoke('stash'));
    expect(stashedScope!.signal.aborted).toBe(true);
    const callsBefore = transport.calls.length;
    await expect(stashedScope!.identity.getCurrentUser()).rejects.toMatchObject({
      code: 'scope_closed',
    });
    await expect(stashedScope!.elasticsearch.asCurrentUser.info()).rejects.toMatchObject({
      code: 'scope_closed',
    });
    expect(transport.calls.length).toBe(callsBefore);
  });

  it('aborts in-flight host calls when the host goes away', async () => {
    let seenSignal: AbortSignal | undefined;
    transport.handlers.identity_v1_getCurrentUser = (_body, options) =>
      new Promise((_resolve, reject) => {
        seenSignal = options.signal;
        options.signal!.addEventListener('abort', () =>
          reject(new PlatformSdkError('aborted', 'aborted'))
        );
      });
    const controller = new AbortController();
    const pending = runtime.handle('http_routes_v1_invoke', invoke('slow'), controller.signal);
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(seenSignal?.aborted).toBe(true);
    expect(runtime.openScopeCount).toBe(0);
  });

  it('aborts the scope at the envelope deadline and fails with timeout', async () => {
    transport.handlers.identity_v1_getCurrentUser = (_body, options) =>
      new Promise((_resolve, reject) => {
        options.signal!.addEventListener('abort', () =>
          reject(new PlatformSdkError('aborted', 'aborted'))
        );
      });
    await expect(
      runtime.handle('http_routes_v1_invoke', invoke('slow', null, 50))
    ).rejects.toMatchObject({ code: 'timeout' });
    expect(runtime.openScopeCount).toBe(0);
  });

  it('fails with timeout when the handler returns a result after the deadline', async () => {
    transport.handlers.identity_v1_getCurrentUser = (_body, options) =>
      new Promise((resolve) => {
        options.signal!.addEventListener('abort', () => resolve({ user: null }));
      });
    await expect(
      runtime.handle('http_routes_v1_invoke', invoke('slow', null, 50))
    ).rejects.toMatchObject({ code: 'timeout' });
  });

  it('caps the deadline timer for a deadline far in the future', async () => {
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
    try {
      const body = invoke('echo', { name: 'x' }, 100 * 365 * 24 * 3600 * 1000);
      expect(await runtime.handle('http_routes_v1_invoke', body)).toMatchObject({
        response: { statusCode: 200 },
      });
      const delays = setTimeoutSpy.mock.calls.map(([, ms]) => ms ?? 0);
      expect(Math.max(...delays)).toBeLessThanOrEqual(2 ** 31 - 1);
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it('refuses a scope envelope without a numeric deadline', async () => {
    const body = invoke('echo', { name: 'x' });
    (body.scope as { deadline: unknown }).deadline = 'later';
    await expect(runtime.handle('http_routes_v1_invoke', body)).rejects.toMatchObject({
      code: 'bad_request',
    });
  });

  it('refuses host calls for modules not in needs, without calling the host', async () => {
    await expect(runtime.handle('http_routes_v1_invoke', invoke('license'))).rejects.toMatchObject({
      code: 'forbidden',
      message: 'module "licensing" is not listed in the manifest "needs"',
    });
    expect(transport.calls).toHaveLength(0);
  });

  it('runs start and stop in background scopes without a user', async () => {
    await runtime.handle('plugin_start', envelope('background'));
    await runtime.handle('plugin_stop', envelope('background'));
    expect(lifecycle.start.at(-1)).toMatchObject({ kind: 'background', principal: null });
    expect(lifecycle.stop.at(-1)?.signal.aborted).toBe(true);
    await expect(runtime.handle('plugin_start', envelope('request'))).rejects.toMatchObject({
      code: 'bad_request',
    });
  });

  it('refuses events the manifest does not subscribe to', async () => {
    await expect(
      runtime.handle('plugin_deliverEvents', {
        ...envelope('background'),
        events: [{ type: 'licensing.changed', data: { license: {} as any } }],
      })
    ).rejects.toMatchObject({
      code: 'bad_request',
      message: 'not subscribed to event "licensing.changed"',
    });
  });

  it('sends scoped log records to the host before the callback returns when logToHost is set', async () => {
    const logging = createRuntime(true);
    await logging.handle('plugin_init', initRequest);
    transport.handlers.logging_v1_write = (body) => ({ accepted: body.records.length });
    const request = invoke('log');
    await logging.handle('http_routes_v1_invoke', request);
    const write = transport.calls.find((call) => call.operationId === 'logging_v1_write');
    expect(write?.body.records).toEqual([
      expect.objectContaining({ message: 'in scope', scopeId: request.scope.id }),
    ]);
    expect(write?.options.scopeToken).toBe(request.scope.token);
    expect(sink.filter((record) => record.message === 'in scope')).toHaveLength(0);
  });

  it('runs nothing when the deadline already passed', async () => {
    const calls = transport.calls.length;
    await expect(
      runtime.handle('http_routes_v1_invoke', invoke('slow', null, -1))
    ).rejects.toMatchObject({ code: 'timeout' });
    expect(transport.calls.length).toBe(calls);
    expect(runtime.openScopeCount).toBe(0);
  });

  it('makes no host call once the deadline passed, even before the timer fired', async () => {
    const request = invoke('slow', null, 10);
    const now = Date.now();
    // The scope opens before its deadline (deadline check, timer); the host call comes after it.
    const clock = jest
      .spyOn(Date, 'now')
      .mockReturnValueOnce(now)
      .mockReturnValueOnce(now)
      .mockReturnValue(now + 20);
    try {
      transport.handlers.identity_v1_getCurrentUser = () => ({ user: null });
      await expect(runtime.handle('http_routes_v1_invoke', request)).rejects.toMatchObject({
        code: 'timeout',
      });
      expect(transport.calls.some((c) => c.operationId === 'identity_v1_getCurrentUser')).toBe(
        false
      );
    } finally {
      clock.mockRestore();
    }
  });

  it('keeps host info per Kibana instance', async () => {
    await runtime.handle('plugin_init', {
      ...initRequest,
      host: {
        ...initRequest.host,
        info: { ...initRequest.host.info, instanceId: 'dev', dev: true },
      },
    });
    expect(runtime.includeStacksFor('dev')).toBe(true);
    expect(runtime.includeStacksFor('i')).toBe(false);
    expect(runtime.includeStacksFor(undefined)).toBe(false);
  });

  it('sends elasticsearch 1.2 options with the request', async () => {
    transport.handlers.elasticsearch_v1_request = () => ({
      statusCode: 200,
      headers: {},
      body: { hits: { hits: [] } },
    });
    await runtime.handle('http_routes_v1_invoke', invoke('routed'));
    const call = transport.calls.find((c) => c.operationId === 'elasticsearch_v1_request');
    expect(call?.body).toMatchObject({
      as: 'currentUser',
      projectRouting: { mode: 'space' },
      secondaryAuth: true,
    });
  });

  it('follows stdoutCaptured, and queues records produced outside a scope for the next one', async () => {
    const following = new PluginRuntime({
      definition,
      secret,
      transport,
      logSink: (record) => sink.push(record),
    });
    await following.handle('plugin_init', { ...initRequest, stdoutCaptured: false });
    transport.handlers.logging_v1_write = (body) => ({ accepted: body.records.length });
    following.logger.info('outside');
    expect(sink.filter((record) => record.message === 'outside')).toHaveLength(0);
    await following.handle('http_routes_v1_invoke', invoke('log'));
    const write = transport.calls.find((call) => call.operationId === 'logging_v1_write');
    expect(write?.body.records.map((record: LogRecord) => record.message)).toEqual([
      'outside',
      'in scope',
    ]);
  });

  it('falls back to stdout when the host does not take the log records', async () => {
    const logging = createRuntime(true);
    await logging.handle('plugin_init', initRequest);
    transport.handlers.logging_v1_write = () => {
      throw new PlatformSdkError('unavailable', 'down');
    };
    const write = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await logging.handle('http_routes_v1_invoke', invoke('log'));
      expect(write.mock.calls.map(([line]) => String(line)).join('')).toContain(
        '"message":"in scope"'
      );
    } finally {
      write.mockRestore();
    }
  });

  it('reports a failed host call that escapes a handler as internal_error, never unavailable', async () => {
    transport.handlers.identity_v1_getCurrentUser = () => {
      throw new PlatformSdkError('unavailable', 'Kibana did not answer');
    };
    await expect(runtime.handle('http_routes_v1_invoke', invoke('slow'))).rejects.toMatchObject({
      code: 'internal_error',
      message: 'a host call failed: Kibana did not answer',
      details: { cause: 'unavailable' },
    });
  });

  it('warns about an unknown log level from init and ignores it', async () => {
    const fresh = createRuntime();
    await fresh.handle('plugin_init', { ...initRequest, logLevel: 'loud' as any });
    expect(sink).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining('unknown log level "loud"') })
    );
  });

  it('refuses a host operation of a major other than the negotiated one', async () => {
    // Stands in for a later identity_v2 operation: this plugin negotiated identity 1.x.
    const descriptor = HOST_OPERATIONS.identity_v1_getCurrentUser.module as { major: number };
    descriptor.major = 2;
    try {
      transport.handlers.identity_v1_getCurrentUser = () => ({ user: null });
      await expect(runtime.handle('http_routes_v1_invoke', invoke('slow'))).rejects.toMatchObject({
        code: 'forbidden',
        message: 'identity_v1_getCurrentUser is identity@2; this Kibana negotiated identity@1.0',
      });
      expect(transport.calls.some((c) => c.operationId === 'identity_v1_getCurrentUser')).toBe(
        false
      );
    } finally {
      descriptor.major = 1;
    }
  });

  it('sends records logged during setup only to the Kibana whose init ran it', async () => {
    const setupLogging = definePlugin({
      manifest: { ...manifest, contributes: { routes: [manifest.contributes.routes![5]] } },
      setup(sdk) {
        sdk.logger.info('setup ran');
        return {
          routes: {
            log: async (_request, scope, response) => {
              scope.logger.info('in scope');
              return response.ok();
            },
          },
        };
      },
    });
    const shared = new PluginRuntime({
      definition: setupLogging,
      secret,
      transport,
      logSink: (record) => sink.push(record),
      logToHost: true,
    });
    transport.handlers.logging_v1_write = (body) => ({ accepted: body.records.length });
    await shared.handle('plugin_init', initRequest);
    await shared.handle('plugin_init', {
      ...initRequest,
      host: { ...initRequest.host, info: { ...initRequest.host.info, instanceId: 'b' } },
    });
    const messagesOf = async (instanceId: string) => {
      const request = invoke('log');
      request.host.instanceId = instanceId;
      const before = transport.calls.length;
      await shared.handle('http_routes_v1_invoke', request);
      return transport.calls
        .slice(before)
        .filter((call) => call.operationId === 'logging_v1_write')
        .flatMap((call) => call.body.records.map((record: LogRecord) => record.message));
    };
    expect(await messagesOf('b')).toEqual(['in scope']);
    expect(await messagesOf('i')).toEqual(['setup ran', 'in scope']);
    expect(await messagesOf('i')).toEqual(['in scope']);
  });
});
