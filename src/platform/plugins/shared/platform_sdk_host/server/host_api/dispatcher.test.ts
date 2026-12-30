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
import { generateSecret, signToken } from '@kbn/platform-sdk-node';
import { ScopeStore } from '../scopes';
import { HostApiDispatcher, type DispatchTarget } from './dispatcher';

const manifest: PluginManifest = {
  id: 'p',
  version: '1.0.0',
  protocol: 1,
  needs: { elasticsearch: 1, identity: 1, logging: 1 },
  contributes: {},
};

function setup() {
  const secret = generateSecret();
  const scopes = new ScopeStore();
  const coreStart = coreMock.createStart();
  const relog = jest.fn();
  const target: DispatchTarget = { manifest, secret, relog };
  const dispatcher = new HostApiDispatcher({
    getTarget: (id) => (id === 'p' ? target : undefined),
    scopes,
    getCoreStart: () => coreStart,
    getLicensing: () => undefined,
    descriptor: {
      protocol: [1],
      modules: { elasticsearch: [1] },
      info: { kibanaVersion: '9.4.0', buildFlavor: 'traditional', dev: false },
    },
  });
  const request = httpServerMock.createKibanaRequest();
  const scope = scopes.openScope('p', request);
  const scopeToken = signToken({ pluginId: 'p', scopeId: scope.id }, secret);
  const pluginToken = signToken({ pluginId: 'p' }, secret);
  const scopedClient = jest.mocked(coreStart.elasticsearch.client.asScoped).mock.results;
  return { secret, scopes, coreStart, relog, dispatcher, request, scope, scopeToken, pluginToken, scopedClient };
}

describe('HostApiDispatcher', () => {
  it('requires a valid token for a registered plugin', async () => {
    const { dispatcher } = setup();
    await expect(dispatcher.dispatch('host_getDescriptor', undefined, undefined)).rejects.toMatchObject({
      code: 'unauthorized',
    });
    await expect(
      dispatcher.dispatch('host_getDescriptor', undefined, signToken({ pluginId: 'nope' }, generateSecret()))
    ).rejects.toMatchObject({ code: 'unauthorized', message: 'token does not name a registered plugin' });
    await expect(
      dispatcher.dispatch('host_getDescriptor', undefined, signToken({ pluginId: 'p' }, generateSecret()))
    ).rejects.toMatchObject({ code: 'unauthorized', message: 'invalid token signature' });
  });

  it('only serves modules listed in needs', async () => {
    const { dispatcher, pluginToken } = setup();
    await expect(
      dispatcher.dispatch('licensing_v1_getLicense', {}, pluginToken)
    ).rejects.toMatchObject({
      code: 'forbidden',
      message: 'plugin "p" does not list module "licensing" in needs',
    });
  });

  it('runs currentUser ES requests with the client scoped to the stored request', async () => {
    const { dispatcher, coreStart, request, scopeToken } = setup();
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
      scopeToken
    );
    expect(coreStart.elasticsearch.client.asScoped).toHaveBeenCalledWith(request);
    expect(scoped.asCurrentUser.transport.request).toHaveBeenCalledWith(
      { method: 'POST', path: '/_ingest/pipeline/_simulate', querystring: undefined, body: { a: 1 } },
      expect.objectContaining({ meta: true })
    );
    expect(result).toEqual({
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: { ok: true },
    });
  });

  it('returns Elasticsearch error responses as data', async () => {
    const { dispatcher, coreStart, request, scopeToken } = setup();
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
        scopeToken
      )
    ).toEqual({
      statusCode: 403,
      headers: { 'content-type': 'application/json' },
      body: { error: { type: 'security_exception', reason: 'denied' } },
    });
  });

  it('refuses currentUser without a scope', async () => {
    const { dispatcher, pluginToken } = setup();
    await expect(
      dispatcher.dispatch('elasticsearch_v1_request', { as: 'currentUser', method: 'GET', path: '/' }, pluginToken)
    ).rejects.toMatchObject({ code: 'unauthorized' });
  });

  it('rejects calls for a closed scope and aborts calls in flight when the scope closes', async () => {
    const { dispatcher, coreStart, request, scope, scopes, scopeToken } = setup();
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
      scopeToken
    );
    await new Promise((resolve) => setImmediate(resolve));
    scopes.closeScope(scope.id);
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(seenSignal?.aborted).toBe(true);

    await expect(
      dispatcher.dispatch('identity_v1_getCurrentUser', {}, scopeToken)
    ).rejects.toMatchObject({ code: 'scope_closed' });
  });

  it('returns the current user as plain data', async () => {
    const { dispatcher, coreStart, scopeToken } = setup();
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
    expect(await dispatcher.dispatch('identity_v1_getCurrentUser', {}, scopeToken)).toEqual({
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

  it('identity requires a scope token', async () => {
    const { dispatcher, pluginToken } = setup();
    await expect(
      dispatcher.dispatch('identity_v1_getCurrentUser', {}, pluginToken)
    ).rejects.toMatchObject({ code: 'unauthorized', message: 'a scope token is required' });
  });

  it('re-logs records written through logging_v1_write', async () => {
    const { dispatcher, relog, pluginToken } = setup();
    const record = { '@timestamp': '2026-01-01T00:00:00Z', level: 'info' as const, message: 'hi' };
    expect(
      await dispatcher.dispatch(
        'logging_v1_write',
        { records: [record, { level: 'nope', message: 'x' } as any] },
        pluginToken
      )
    ).toEqual({ accepted: 1 });
    expect(relog).toHaveBeenCalledWith(record);
  });
});
