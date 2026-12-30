/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { httpServerMock } from '@kbn/core/server/mocks';
import { createHarness, testDescriptor } from '../__fixtures__/harness';
import { testPlugin, testPluginManifest } from '../__fixtures__/test_plugin';
import { InProcessBackend } from './in_process';

async function startInProcess() {
  const harness = createHarness();
  const plugin = harness.register(testPluginManifest);
  const backend = new InProcessBackend(
    plugin.backendContext(testDescriptor, () => 'in-process:'),
    harness.dispatcher,
    async () => testPlugin
  );
  plugin.backend = backend;
  backend.start();
  await backend.whenReady(5000);
  return { harness, plugin, backend };
}

describe('in_process backend (through the registered routes)', () => {
  it('serves a route with the principal and license snapshot from the scope', async () => {
    const { harness } = await startInProcess();
    jest.mocked(harness.coreStart.security.authc.getCurrentUser).mockReturnValue({
      username: 'elastic',
      roles: ['superuser'],
    } as any);
    const request = httpServerMock.createKibanaRequest({
      method: 'post',
      path: '/api/sdk_test_fixture/echo',
      body: { hello: 'world' },
    });
    const response = await harness.callRoute('post', '/api/sdk_test_fixture/echo', request);
    expect(response.custom).toHaveBeenCalledWith({
      statusCode: 200,
      body: {
        body: { hello: 'world' },
        principal: { username: 'elastic', roles: ['superuser'] },
        license: expect.objectContaining({ isActive: true, isAvailable: true }),
      },
    });
    expect(harness.scopes.size).toBe(0);
  });

  it('round trips host calls (identity) through the dispatcher', async () => {
    const { harness } = await startInProcess();
    jest.mocked(harness.coreStart.security.authc.getCurrentUser).mockReturnValue({
      username: 'elastic',
      roles: [],
      enabled: true,
      authentication_realm: { name: 'r', type: 'r' },
      lookup_realm: { name: 'r', type: 'r' },
      authentication_provider: { name: 'basic', type: 'basic' },
      authentication_type: 'realm',
      elastic_cloud_user: false,
    } as any);
    const response = await harness.callRoute('get', '/api/sdk_test_fixture/whoami');
    expect((response.custom.mock.calls[0][0] as any).body.user.username).toBe('elastic');
  });

  it('rejects responses that would not survive JSON (serialization guard)', async () => {
    const { harness } = await startInProcess();
    await expect(harness.callRoute('get', '/api/sdk_test_fixture/date')).rejects.toThrow(
      'http_routes_v1_invoke response is not JSON-serializable: http_routes_v1_invoke response.response.body.when is an instance of Date'
    );
  });

  it('turns handler errors into a thrown error (Kibana answers its usual 500)', async () => {
    const { harness } = await startInProcess();
    await expect(harness.callRoute('get', '/api/sdk_test_fixture/boom')).rejects.toThrow(
      'handler failed'
    );
  });

  it('fails to start when the loaded definition does not match the registered manifest', async () => {
    const harness = createHarness();
    const plugin = harness.register(testPluginManifest);
    const backend = new InProcessBackend(
      plugin.backendContext(testDescriptor, () => 'in-process:'),
      harness.dispatcher,
      async () => ({ ...testPlugin, manifest: { ...testPluginManifest, version: '2.0.0' } })
    );
    backend.start();
    await expect(backend.whenReady(5000)).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('route registration', () => {
  it('registers manifest routes with the declared security and pass-through validation', () => {
    const harness = createHarness();
    harness.register(testPluginManifest);
    const [config] = harness.router.post.mock.calls.find(
      ([c]) => c.path === '/api/sdk_test_fixture/echo'
    )!;
    expect(config).toMatchObject({
      path: '/api/sdk_test_fixture/echo',
      security: { authz: { enabled: false, reason: 'test fixture' } },
    });
    expect(Object.keys(config.validate as object)).toEqual(['params', 'query', 'body']);
  });

  it('answers 503 with the structured error when negotiation failed', async () => {
    const harness = createHarness();
    harness.register({ ...testPluginManifest, needs: { ...testPluginManifest.needs, tasks: 1 } });
    const response = await harness.callRoute('get', '/api/sdk_test_fixture/pid');
    expect(response.customError).toHaveBeenCalledWith({
      statusCode: 503,
      body: {
        message:
          'plugin "sdkTestFixture" is not compatible with this Kibana: host does not serve module "tasks"',
        attributes: {
          code: 'incompatible',
          details: { missingModules: ['tasks'], unsupportedMajors: [] },
        },
      },
    });
  });

  it('registers versioned routes when the manifest declares versions', () => {
    const harness = createHarness();
    harness.register({
      ...testPluginManifest,
      id: 'versionedFixture',
      contributes: {
        routes: [
          {
            id: 'v',
            method: 'get',
            path: '/api/versioned_fixture',
            versions: ['2023-10-31'],
            security: { authz: { requiredPrivileges: ['read'] } },
          },
        ],
      },
    });
    expect(harness.router.versioned.get).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/api/versioned_fixture',
        access: 'public',
        security: { authz: { requiredPrivileges: ['read'] } },
      })
    );
  });
});
