/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { coreMock, httpServerMock } from '@kbn/core/server/mocks';
import type { PluginManifest } from '@kbn/platform-sdk';
import { generateSecret } from '@kbn/platform-sdk-node';
import { ScopeStore, type HostScope } from '../../scopes';
import { HostApiDispatcher } from '../dispatcher';
import { PluginQuotas } from '../quota';
import { restrictedEndpoint } from './elasticsearch';
import { HOST_MODULES } from '.';
import type { DispatchTarget } from './types';
import { servedModules } from '../../__fixtures__/harness';

const baseManifest: PluginManifest = {
  id: 'p',
  version: '1.0.0',
  protocol: 1,
  needs: { elasticsearch: '1.2', 'savedObjects.client': '1.1' },
  contributes: {
    savedObjectTypes: [{ name: 'p-thing', namespaceType: 'single', mappings: { properties: {} } }],
  },
};

function setup({
  manifest = baseManifest,
  permissions = [] as string[],
  quotas,
}: { manifest?: PluginManifest; permissions?: string[]; quotas?: PluginQuotas } = {}) {
  const secret = generateSecret();
  const scopes = new ScopeStore();
  const coreStart = coreMock.createStart();
  const target: DispatchTarget = {
    id: 'p',
    manifest,
    secret,
    relog: jest.fn(),
    hasPermission: (permission) => permissions.includes(permission),
    emitContractEvent: jest.fn(),
  };
  const dispatcher = new HostApiDispatcher({
    modules: HOST_MODULES,
    getTarget: (id) => (id === 'p' ? target : undefined),
    scopes,
    quotas,
    services: {
      getTaskManager: () => undefined,
      coreStart: () => coreStart,
      getLicensing: () => undefined,
      descriptor: { protocol: [1], modules: servedModules(), info: {} as any },
    },
  });
  const request = httpServerMock.createKibanaRequest();
  const open = (kind: 'request' | 'background' = 'request'): HostScope =>
    scopes.openScope({
      pluginId: 'p',
      kind,
      ...(kind === 'request' ? { request } : {}),
      lifetimeMs: 60_000,
      maxBodyBytes: 1024,
    });
  const credsFor = (scope: HostScope) => ({ secret, scopeToken: scope.token });
  const scoped = coreStart.elasticsearch.client.asScoped(request);
  (coreStart.elasticsearch.client.asScoped as jest.Mock).mockReturnValue(scoped);
  for (const client of [
    scoped.asCurrentUser,
    scoped.asSecondaryAuthUser,
    coreStart.elasticsearch.client.asInternalUser,
  ]) {
    (client.transport.request as jest.Mock).mockResolvedValue({
      statusCode: 200,
      headers: {},
      body: {},
    });
  }
  return { dispatcher, coreStart, scoped, request, open, credsFor };
}

describe('elasticsearch security-sensitive endpoints', () => {
  it('classifies the endpoint families, whatever the encoding', () => {
    for (const [method, path] of [
      ['POST', '/_security/api_key'],
      ['PUT', '/_security/api_key/grant'],
      ['POST', '/_security/user/victim'],
      ['GET', '/_security/role'],
      ['POST', '/_security/service/elastic/fleet-server/credential/token'],
      ['POST', '/_security/oauth2/token'],
      ['POST', '//_security//api_key'],
      ['POST', '/%5Fsecurity/api_key'],
      ['POST', '/%255Fsecurity/api_key'],
      ['POST', '/_SECURITY/api_key'],
      ['POST', '/_xpack/security/user/x'],
      ['PUT', '/_snapshot/repo'],
      ['POST', '/_snapshot/repo/snap/_restore'],
      ['PUT', '/_slm/policy/x'],
      ['PUT', '/_cluster/settings'],
      ['POST', '/_license/start_trial'],
      ['POST', '/_nodes/reload_secure_settings'],
      ['POST', '/_nodes/n1/reload_secure_settings'],
      ['PUT', '/_nodes/n1/shutdown'],
      ['POST', '/_fleet/secret'],
      ['POST', '/_connector/_secret'],
    ]) {
      expect([method, path, restrictedEndpoint(method, path)]).toEqual([
        method,
        path,
        expect.any(String),
      ]);
    }
    for (const [method, path] of [
      ['GET', '/_security/_authenticate'],
      ['POST', '/_security/user/_has_privileges'],
      ['GET', '/_security/user/_privileges'],
      ['GET', '/_cluster/settings'],
      ['GET', '/_license'],
      ['POST', '/_ingest/pipeline/_simulate'],
      ['POST', '/logs-*/_search'],
      ['GET', '/_nodes/stats'],
    ]) {
      expect([method, path, restrictedEndpoint(method, path)]).toEqual([method, path, undefined]);
    }
  });

  it('refuses them with every principal unless the plugin has elasticsearch.security', async () => {
    const { dispatcher, open, credsFor, coreStart } = setup({
      permissions: ['elasticsearch.internalUser'],
    });
    for (const as of ['currentUser', 'internalUser'] as const) {
      await expect(
        dispatcher.dispatch(
          'elasticsearch_v1_request',
          { as, method: 'POST', path: '/_security/api_key', body: { name: 'minted' } },
          credsFor(open())
        )
      ).rejects.toMatchObject({
        code: 'forbidden',
        message: expect.stringContaining('elasticsearch.security'),
      });
    }
    expect(coreStart.elasticsearch.client.asInternalUser.transport.request).not.toHaveBeenCalled();

    const allowed = setup({ permissions: ['elasticsearch.security'] });
    await expect(
      allowed.dispatcher.dispatch(
        'elasticsearch_v1_request',
        { as: 'currentUser', method: 'POST', path: '/_security/api_key', body: { name: 'x' } },
        allowed.credsFor(allowed.open())
      )
    ).resolves.toMatchObject({ statusCode: 200 });
  });

  it('refuses dot segments and unknown fields', async () => {
    const { dispatcher, open, credsFor } = setup();
    for (const body of [
      { as: 'currentUser', method: 'GET', path: '/x/../_security/api_key' },
      { as: 'currentUser', method: 'GET', path: '/_search', headers: { a: 'b' } },
    ]) {
      await expect(
        dispatcher.dispatch('elasticsearch_v1_request', body as any, credsFor(open()))
      ).rejects.toMatchObject({ code: 'bad_request' });
    }
  });
});

describe('elasticsearch 1.2 and minor gating', () => {
  it('routes with projectRouting and secondary auth through core', async () => {
    const { dispatcher, open, credsFor, coreStart, scoped, request } = setup({
      permissions: ['elasticsearch.internalUser'],
    });
    await dispatcher.dispatch(
      'elasticsearch_v1_request',
      {
        as: 'currentUser',
        method: 'GET',
        path: '/_metering/stats',
        projectRouting: { mode: 'expression', value: '_alias:*' },
        secondaryAuth: true,
      },
      credsFor(open())
    );
    expect(coreStart.elasticsearch.client.asScoped).toHaveBeenLastCalledWith(request, {
      projectRouting: 'expression',
      value: '_alias:*',
    });
    expect(scoped.asSecondaryAuthUser.transport.request).toHaveBeenCalledTimes(1);
  });

  it('needs elasticsearch.internalUser for secondary auth', async () => {
    const { dispatcher, open, credsFor } = setup();
    await expect(
      dispatcher.dispatch(
        'elasticsearch_v1_request',
        { as: 'currentUser', method: 'GET', path: '/_search', secondaryAuth: true },
        credsFor(open())
      )
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('refuses fields newer than the declared minor, even though the host serves them', async () => {
    const { dispatcher, open, credsFor } = setup({
      manifest: { ...baseManifest, needs: { ...baseManifest.needs, elasticsearch: '1.0' } },
    });
    for (const extra of [
      { projectRouting: { mode: 'space' } },
      { as: 'taskUser' },
      { secondaryAuth: false },
    ]) {
      await expect(
        dispatcher.dispatch(
          'elasticsearch_v1_request',
          { as: 'currentUser', method: 'GET', path: '/_search', ...extra } as any,
          credsFor(open())
        )
      ).rejects.toMatchObject({
        code: 'forbidden',
        message: expect.stringContaining('"elasticsearch": "1.'),
      });
    }
  });
});

describe('savedObjects.client confinement', () => {
  const manifest: PluginManifest = {
    ...baseManifest,
    savedObjectTypeAccess: { read: ['dashboard'], write: ['index-pattern'] },
  };

  it('confines currentUser to the own types by default', async () => {
    const { dispatcher, open, credsFor, coreStart } = setup({ manifest });
    for (const type of ['config', 'dashboard', ['p-thing', 'index-pattern']]) {
      await expect(
        dispatcher.dispatch(
          'savedObjects_client_v1_find',
          { as: 'currentUser', type },
          credsFor(open())
        )
      ).rejects.toMatchObject({ code: 'forbidden' });
    }
    expect(coreStart.savedObjects.getScopedClient).not.toHaveBeenCalled();
  });

  it('opens declared types with the read and write permissions', async () => {
    const { dispatcher, open, credsFor, coreStart, request } = setup({
      manifest,
      permissions: ['savedObjects.readTypes', 'savedObjects.writeTypes'],
    });
    const client = coreStart.savedObjects.getScopedClient(request);
    coreStart.savedObjects.getScopedClient.mockReturnValue(client);
    (client.find as jest.Mock).mockResolvedValue({ saved_objects: [], total: 0 });
    (client.create as jest.Mock).mockResolvedValue({ id: '1' });
    await expect(
      dispatcher.dispatch(
        'savedObjects_client_v1_find',
        { as: 'currentUser', type: ['dashboard', 'index-pattern', 'p-thing'] },
        credsFor(open())
      )
    ).resolves.toMatchObject({ result: { total: 0 } });
    // Read access does not include writes.
    await expect(
      dispatcher.dispatch(
        'savedObjects_client_v1_create',
        { as: 'currentUser', type: 'dashboard', attributes: {} },
        credsFor(open())
      )
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      dispatcher.dispatch(
        'savedObjects_client_v1_create',
        { as: 'currentUser', type: 'index-pattern', attributes: {} },
        credsFor(open())
      )
    ).resolves.toMatchObject({ result: { id: '1' } });
  });

  it('lets a plugin use and close only the points in time it opened', async () => {
    const { dispatcher, open, credsFor, coreStart, request } = setup();
    const client = coreStart.savedObjects.getScopedClient(request);
    coreStart.savedObjects.getScopedClient.mockReturnValue(client);
    (client.openPointInTimeForType as jest.Mock).mockResolvedValue({ id: 'pit-1' });
    (client.closePointInTime as jest.Mock).mockResolvedValue({ succeeded: true });
    await expect(
      dispatcher.dispatch(
        'savedObjects_client_v1_closePointInTime',
        { as: 'currentUser', id: 'someone-elses-pit' },
        credsFor(open())
      )
    ).rejects.toMatchObject({ code: 'forbidden' });
    await dispatcher.dispatch(
      'savedObjects_client_v1_openPointInTime',
      { as: 'currentUser', type: 'p-thing' },
      credsFor(open())
    );
    await expect(
      dispatcher.dispatch(
        'savedObjects_client_v1_closePointInTime',
        { as: 'currentUser', id: 'pit-1' },
        credsFor(open())
      )
    ).resolves.toEqual({ result: { succeeded: true } });
    expect(client.closePointInTime).toHaveBeenCalledTimes(1);
  });
});

describe('per-plugin quotas', () => {
  it('answers rate_limited over the in-flight cap and the rate', async () => {
    let now = 0;
    const quotas = new PluginQuotas({ maxInFlight: 1, ratePerSecond: 2, burst: 2 }, () => now);
    const release = quotas.acquire('p');
    expect(() => quotas.acquire('p')).toThrow(expect.objectContaining({ code: 'rate_limited' }));
    // Another plugin is not affected.
    expect(() => quotas.acquire('q')()).not.toThrow();
    release();
    quotas.acquire('p')();
    let error: any;
    try {
      quotas.acquire('p');
    } catch (e) {
      error = e;
    }
    expect(error).toMatchObject({ code: 'rate_limited', statusCode: 429 });
    expect(error.details.retryAfterMs).toBe(500);
    now += 500;
    expect(() => quotas.acquire('p')()).not.toThrow();
  });

  it('is applied by the dispatcher', async () => {
    const quotas = new PluginQuotas({ maxInFlight: 10, ratePerSecond: 1, burst: 1 });
    const { dispatcher, open, credsFor } = setup({ quotas });
    const body = { as: 'currentUser' as const, method: 'GET' as const, path: '/_search' };
    await dispatcher.dispatch('elasticsearch_v1_request', body, credsFor(open()));
    await expect(
      dispatcher.dispatch('elasticsearch_v1_request', body, credsFor(open()))
    ).rejects.toMatchObject({ code: 'rate_limited' });
  });
});
