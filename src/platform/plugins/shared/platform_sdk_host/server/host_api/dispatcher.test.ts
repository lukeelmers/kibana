/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { errors } from '@elastic/elasticsearch';
import type { AuthenticatedUser } from '@kbn/core/server';
import { coreMock, httpServerMock } from '@kbn/core/server/mocks';
import type { PluginManifest } from '@kbn/platform-sdk';
import { generateSecret } from '@kbn/platform-sdk-node';
import { ScopeStore, type HostScope } from '../scopes';
import { HostApiDispatcher } from './dispatcher';
import { HOST_MODULES } from './modules';
import type { DispatchTarget, HostModule } from './modules/types';
import { servedModules } from '../__fixtures__/harness';

const manifest: PluginManifest = {
  id: 'p',
  version: '1.0.0',
  protocol: 1,
  needs: { elasticsearch: '1.0', identity: '1.0' },
  contributes: {},
};

function setup({ permissions = [] as string[] } = {}) {
  const secret = generateSecret();
  const scopes = new ScopeStore();
  const coreStart = coreMock.createStart();
  const relog = jest.fn().mockReturnValue(true);
  const target: DispatchTarget = {
    id: 'p',
    manifest,
    secret,
    relog,
    hasPermission: (permission) => permissions.includes(permission),
    emitContractEvent: jest.fn(),
  };
  const other: DispatchTarget = { ...target, id: 'q', secret: generateSecret() };
  const dispatcher = new HostApiDispatcher({
    modules: HOST_MODULES,
    getTarget: (id) => (id === 'p' ? target : id === 'q' ? other : undefined),
    scopes,
    services: {
      getTaskManager: () => undefined,
      coreStart: () => coreStart,
      getLicensing: () => undefined,
      descriptor: {
        protocol: [1],
        modules: servedModules(),
        info: { kibanaVersion: '9.4.0', buildFlavor: 'traditional', dev: false, instanceId: 'i' },
      },
    },
  });
  const request = httpServerMock.createKibanaRequest();
  const open = (kind: 'request' | 'background' = 'request', pluginId = 'p'): HostScope =>
    scopes.openScope({
      pluginId,
      kind,
      ...(kind === 'request' ? { request } : {}),
      lifetimeMs: 60_000,
      maxBodyBytes: 1024,
    });
  const scope = open();
  const creds = { secret, scopeToken: scope.token };
  return { secret, scopes, coreStart, relog, dispatcher, request, open, scope, creds, other };
}

describe('HostApiDispatcher', () => {
  it('needs the secret of the plugin that owns the scope, with 1 message for every failure', async () => {
    const { dispatcher, secret, scope, other, open } = setup();
    const unauthorized = { code: 'unauthorized', message: 'unauthorized' };
    const call = (credentials: { secret?: string; scopeToken?: string }) =>
      dispatcher.dispatch('host_getDescriptor', undefined, credentials);
    await expect(call({})).rejects.toMatchObject(unauthorized);
    await expect(call({ secret })).rejects.toMatchObject(unauthorized);
    await expect(call({ scopeToken: scope.token })).rejects.toMatchObject(unauthorized);
    await expect(call({ secret: generateSecret(), scopeToken: scope.token })).rejects.toMatchObject(
      unauthorized
    );
    // The scope id is not a credential; only the token is.
    await expect(call({ secret, scopeToken: scope.id })).rejects.toMatchObject(unauthorized);
    // Another plugin's secret cannot use this plugin's scope, and the reverse.
    await expect(call({ secret: other.secret, scopeToken: scope.token })).rejects.toMatchObject(
      unauthorized
    );
    await expect(call({ secret, scopeToken: open('request', 'q').token })).rejects.toMatchObject(
      unauthorized
    );
    await expect(call({ secret, scopeToken: scope.token })).resolves.toMatchObject({
      protocol: [1],
    });
  });

  it('tells the owner, and only the owner, that a scope is closed', async () => {
    const { dispatcher, secret, scope, scopes, other } = setup();
    scopes.closeScope(scope);
    await expect(
      dispatcher.dispatch('host_getDescriptor', undefined, { secret, scopeToken: scope.token })
    ).rejects.toMatchObject({ code: 'scope_closed' });
    await expect(
      dispatcher.dispatch('host_getDescriptor', undefined, {
        secret: other.secret,
        scopeToken: scope.token,
      })
    ).rejects.toMatchObject({ code: 'unauthorized' });
  });

  it('only serves modules listed in needs; logging is implicit', async () => {
    const { dispatcher, creds } = setup();
    await expect(dispatcher.dispatch('licensing_v1_getLicense', {}, creds)).rejects.toMatchObject({
      code: 'forbidden',
      message: 'plugin "p" does not list module "licensing" in needs',
    });
    await expect(dispatcher.dispatch('logging_v1_write', { records: [] }, creds)).resolves.toEqual({
      accepted: 0,
    });
  });

  it('refuses asInternalUser without the elasticsearch.internalUser permission', async () => {
    const { dispatcher, creds, coreStart } = setup();
    await expect(
      dispatcher.dispatch(
        'elasticsearch_v1_request',
        { as: 'internalUser', method: 'GET', path: '/' },
        creds
      )
    ).rejects.toMatchObject({
      code: 'forbidden',
      message: 'plugin "p" does not have the "elasticsearch.internalUser" permission',
    });
    expect(coreStart.elasticsearch.client.asInternalUser.transport.request).not.toHaveBeenCalled();
  });

  it('serves asInternalUser to a plugin with the permission, also in a background scope', async () => {
    const { dispatcher, secret, coreStart, open } = setup({
      permissions: ['elasticsearch.internalUser'],
    });
    (
      coreStart.elasticsearch.client.asInternalUser.transport.request as jest.Mock
    ).mockResolvedValue({
      statusCode: 200,
      headers: {},
      body: { cluster_name: 'x' },
    });
    await expect(
      dispatcher.dispatch(
        'elasticsearch_v1_request',
        { as: 'internalUser', method: 'GET', path: '/' },
        { secret, scopeToken: open('background').token }
      )
    ).resolves.toMatchObject({ statusCode: 200, body: { cluster_name: 'x' } });
  });

  it('refuses user-bound operations in a background scope', async () => {
    const { dispatcher, secret, open } = setup();
    const creds = { secret, scopeToken: open('background').token };
    await expect(
      dispatcher.dispatch(
        'elasticsearch_v1_request',
        { as: 'currentUser', method: 'GET', path: '/' },
        creds
      )
    ).rejects.toMatchObject({ code: 'not_available' });
    await expect(
      dispatcher.dispatch('identity_v1_getCurrentUser', {}, creds)
    ).rejects.toMatchObject({
      code: 'not_available',
    });
  });

  it.each([
    [{ as: 'kibana_system', method: 'GET', path: '/' }],
    [{ as: 'currentUser', method: 'TRACE', path: '/' }],
    [{ as: 'currentUser', method: 'GET', path: 'no-slash' }],
    [{ as: 'currentUser', method: 'GET', path: '/', querystring: { a: { b: 1 } } }],
    [{ as: 'currentUser', method: 'POST', path: '/_bulk', body: {}, bulkBody: [] }],
  ])('rejects the malformed elasticsearch request %j', async (body) => {
    const { dispatcher, creds } = setup();
    await expect(
      dispatcher.dispatch('elasticsearch_v1_request', body as any, creds)
    ).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('runs currentUser ES requests with the client scoped to the stored request', async () => {
    const { dispatcher, coreStart, request, creds } = setup();
    const scoped = coreStart.elasticsearch.client.asScoped(request);
    jest.mocked(coreStart.elasticsearch.client.asScoped).mockClear();
    jest.mocked(coreStart.elasticsearch.client.asScoped).mockReturnValue(scoped);
    (scoped.asCurrentUser.transport.request as jest.Mock).mockResolvedValue({
      statusCode: 200,
      headers: { 'content-type': 'application/json', 'x-secret': 'no' },
      body: { ok: true },
    });

    const result = await dispatcher.dispatch(
      'elasticsearch_v1_request',
      { as: 'currentUser', method: 'POST', path: '/_ingest/pipeline/_simulate', body: { a: 1 } },
      creds
    );
    expect(coreStart.elasticsearch.client.asScoped).toHaveBeenCalledWith(request);
    expect(scoped.asCurrentUser.transport.request).toHaveBeenCalledWith(
      {
        method: 'POST',
        path: '/_ingest/pipeline/_simulate',
        querystring: undefined,
        body: { a: 1 },
      },
      expect.objectContaining({ meta: true })
    );
    expect(result).toEqual({
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: { ok: true },
    });
  });

  it('returns Elasticsearch error responses as data', async () => {
    const { dispatcher, coreStart, request, creds } = setup();
    const scoped = coreStart.elasticsearch.client.asScoped(request);
    jest.mocked(coreStart.elasticsearch.client.asScoped).mockReturnValue(scoped);
    (scoped.asCurrentUser.transport.request as jest.Mock).mockRejectedValue(
      new errors.ResponseError({
        statusCode: 403,
        headers: { 'content-type': 'application/json' },
        body: { error: { type: 'security_exception', reason: 'denied' } },
        warnings: null,
        meta: {} as any,
      })
    );
    expect(
      await dispatcher.dispatch(
        'elasticsearch_v1_request',
        { as: 'currentUser', method: 'GET', path: '/_security/_authenticate' },
        creds
      )
    ).toEqual({
      statusCode: 403,
      headers: { 'content-type': 'application/json' },
      body: { error: { type: 'security_exception', reason: 'denied' } },
    });
  });

  it('aborts calls in flight when the scope closes, and rejects later calls', async () => {
    const { dispatcher, coreStart, request, scope, scopes, creds } = setup();
    const scoped = coreStart.elasticsearch.client.asScoped(request);
    jest.mocked(coreStart.elasticsearch.client.asScoped).mockReturnValue(scoped);
    let seenSignal: AbortSignal | undefined;
    (scoped.asCurrentUser.transport.request as jest.Mock).mockImplementation(
      (_params, options) =>
        new Promise((_resolve, reject) => {
          seenSignal = options.signal;
          options.signal.addEventListener('abort', () =>
            reject(new errors.RequestAbortedError('aborted'))
          );
        })
    );
    const pending = dispatcher.dispatch(
      'elasticsearch_v1_request',
      { as: 'currentUser', method: 'GET', path: '/_search' },
      creds
    );
    await new Promise((resolve) => setImmediate(resolve));
    scopes.closeScope(scope);
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(seenSignal?.aborted).toBe(true);

    await expect(
      dispatcher.dispatch('identity_v1_getCurrentUser', {}, creds)
    ).rejects.toMatchObject({
      code: 'scope_closed',
    });
  });

  it('returns the current user as plain data', async () => {
    const { dispatcher, coreStart, creds } = setup();
    jest.mocked(coreStart.security.authc.getCurrentUser).mockReturnValue({
      username: 'elastic',
      roles: ['superuser'],
      enabled: true,
      metadata: { _reserved: true },
      authentication_realm: { name: 'reserved', type: 'reserved' },
      lookup_realm: { name: 'reserved', type: 'reserved' },
      authentication_provider: { type: 'basic', name: 'basic' },
      authentication_type: 'realm',
      elastic_cloud_user: false,
      profile_uid: 'u_1',
      http_authentication_scheme: 'basic',
    } as AuthenticatedUser);
    expect(await dispatcher.dispatch('identity_v1_getCurrentUser', {}, creds)).toEqual({
      user: {
        username: 'elastic',
        roles: ['superuser'],
        enabled: true,
        full_name: null,
        email: null,
        profile_uid: 'u_1',
        authentication_realm: { name: 'reserved', type: 'reserved' },
        lookup_realm: { name: 'reserved', type: 'reserved' },
        authentication_provider: { type: 'basic', name: 'basic' },
        authentication_type: 'realm',
        elastic_cloud_user: false,
      },
    });
  });

  it('re-logs records written through logging_v1_write and caps the batch', async () => {
    const { dispatcher, relog, creds } = setup();
    relog.mockImplementation((record) => record.level === 'info');
    const record = { '@timestamp': '2026-01-01T00:00:00Z', level: 'info' as const, message: 'hi' };
    expect(
      await dispatcher.dispatch(
        'logging_v1_write',
        { records: [record, { level: 'nope', message: 'x' } as any] },
        creds
      )
    ).toEqual({ accepted: 1 });
    expect(relog).toHaveBeenCalledWith(record, expect.any(String));
    await expect(
      dispatcher.dispatch('logging_v1_write', { records: new Array(1001).fill(record) }, creds)
    ).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('serves each operation from exactly 1 module', () => {
    const duplicate: HostModule = {
      name: 'logging',
      operations: HOST_MODULES[1].operations,
    };
    expect(
      () =>
        new HostApiDispatcher({
          modules: [...HOST_MODULES, duplicate],
          getTarget: () => undefined,
          scopes: new ScopeStore(),
          services: {} as any,
        })
    ).toThrow('host operation logging_v1_write is registered twice');
  });
});
