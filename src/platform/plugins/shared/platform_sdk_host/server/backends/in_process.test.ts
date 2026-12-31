/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { Subject } from 'rxjs';
import { httpServerMock } from '@kbn/core/server/mocks';
import { loggingSystemMock } from '@kbn/core/server/mocks';
import { createHarness, type HarnessOptions } from '../__fixtures__/harness';
import { testPlugin, testPluginManifest } from '../__fixtures__/test_plugin';
import { InProcessBackend } from './in_process';

async function startInProcess(options?: HarnessOptions) {
  const harness = createHarness(options);
  const plugin = harness.register(testPluginManifest);
  const backend = new InProcessBackend(
    harness.backendContext(plugin),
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
        locale: 'en',
        kind: 'request',
      },
      headers: {},
    });
    expect(harness.scopes.size).toBe(0);
  });

  it('runs the plugin route validators and answers 400 with their message', async () => {
    const { harness } = await startInProcess();
    const request = httpServerMock.createKibanaRequest({
      method: 'post',
      path: '/api/sdk_test_fixture/validated',
      body: { n: 'x' },
    });
    const response = await harness.callRoute('post', '/api/sdk_test_fixture/validated', request);
    expect(response.customError).toHaveBeenCalledWith({
      statusCode: 400,
      body: { message: '[n]: expected value of type [number]' },
      headers: {},
    });
  });

  it('forwards only allowlisted request headers and drops disallowed response headers', async () => {
    const { harness } = await startInProcess();
    const request = httpServerMock.createKibanaRequest({
      method: 'get',
      path: '/api/sdk_test_fixture/headers',
      headers: {
        authorization: 'Basic ZWxhc3RpYzpjaGFuZ2VtZQ==',
        cookie: 'sid=1',
        'kbn-xsrf': 'x',
      },
    });
    const response = await harness.callRoute('get', '/api/sdk_test_fixture/headers', request);
    expect(response.custom).toHaveBeenCalledWith({
      statusCode: 200,
      body: { headers: { 'kbn-xsrf': 'x' } },
      headers: { etag: '"1"' },
    });
    expect(loggingSystemMock.collect(harness.logger).debug).toContainEqual([
      'dropped response headers not allowed for SDK plugins: set-cookie, x-custom',
    ]);
  });

  it('refuses asInternalUser to a plugin that did not declare the permission', async () => {
    const { harness } = await startInProcess();
    await expect(harness.callRoute('get', '/api/sdk_test_fixture/internal')).rejects.toMatchObject({
      message: 'plugin "sdkTestFixture" does not have the "elasticsearch.internalUser" permission',
    });
    expect(
      harness.coreStart.elasticsearch.client.asInternalUser.transport.request
    ).not.toHaveBeenCalled();
  });

  it('ends a callback at its deadline with a structured timeout and aborts the scope', async () => {
    const { harness } = await startInProcess({ callbackTimeoutMs: 200 });
    const response = await harness.callRoute('get', '/api/sdk_test_fixture/slow');
    expect(response.customError).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 504,
        body: expect.objectContaining({ attributes: { code: 'timeout' } }),
      })
    );
    expect(harness.scopes.size).toBe(0);
  });

  it('aborts the callback when the end user goes away', async () => {
    const { harness } = await startInProcess();
    const request = httpServerMock.createKibanaRequest({
      method: 'get',
      path: '/api/sdk_test_fixture/slow',
    });
    // The request mock never aborts; give it an aborted$ the test controls.
    const abort$ = new Subject<void>();
    Object.defineProperty(request, 'events', { value: { ...request.events, aborted$: abort$ } });
    const pending = harness.callRoute('get', '/api/sdk_test_fixture/slow', request);
    setTimeout(() => abort$.next(), 50);
    const response = await pending;
    expect(response.customError).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ attributes: { code: 'aborted' } }),
      })
    );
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
      'is an instance of Date'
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
      harness.backendContext(plugin),
      harness.dispatcher,
      async () => ({ ...testPlugin, manifest: { ...testPluginManifest, version: '2.0.0' } })
    );
    backend.start();
    await expect(backend.whenReady(5000)).rejects.toMatchObject({ code: 'incompatible' });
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
    harness.register({
      ...testPluginManifest,
      needs: { ...testPluginManifest.needs, uiSettings: '1.0' },
    });
    const response = await harness.callRoute('get', '/api/sdk_test_fixture/pid');
    expect(response.customError).toHaveBeenCalledWith({
      statusCode: 503,
      body: {
        message:
          'plugin "sdkTestFixture" is not compatible with this Kibana: host does not serve module "uiSettings"',
        attributes: {
          code: 'incompatible',
          // R10: negotiation refusals carry `details.reason` like every other refusal.
          details: {
            reason: 'incompatible',
            missingModules: ['uiSettings'],
            unsupportedVersions: [],
          },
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
