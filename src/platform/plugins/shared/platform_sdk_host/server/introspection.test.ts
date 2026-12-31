/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { httpServerMock, httpServiceMock } from '@kbn/core/server/mocks';
import { ServiceStatusLevels } from '@kbn/core/server';
import { PlatformSdkError } from '@kbn/platform-sdk';
import { createHarness, testDescriptor } from './__fixtures__/harness';
import { testPluginManifest } from './__fixtures__/test_plugin';
import { INTROSPECTION_PATH, describePlugin, registerIntrospectionRoute } from './introspection';

describe('plugin state, status and introspection', () => {
  it('publishes a Kibana service status per state', () => {
    const plugin = createHarness().register(testPluginManifest);
    const levels: unknown[] = [];
    plugin.status$.subscribe((status) => levels.push(status.level));
    plugin.onReadinessChange({ state: 'ready', detail: 'ready', reason: 'started' } as any);
    plugin.onReadinessChange({
      state: 'failed',
      detail: 'failed',
      reason: 'another release',
      error: new PlatformSdkError('incompatible', 'another release is deployed', {
        details: { reason: 'manifest_mismatch' },
      }),
    } as any);
    expect(levels).toEqual([
      ServiceStatusLevels.degraded,
      ServiceStatusLevels.available,
      ServiceStatusLevels.degraded,
    ]);
    expect(plugin.state).toMatchObject({
      state: 'incompatible',
      lastError: { code: 'incompatible', details: { reason: 'manifest_mismatch' } },
    });
  });

  it('describes each plugin without its secret, and lists refused manifests', async () => {
    const plugin = createHarness().register(testPluginManifest);
    const described = describePlugin(plugin);
    expect(described).toMatchObject({
      id: testPluginManifest.id,
      placement: 'in_process',
      manifest: { hash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) },
      negotiated: expect.objectContaining({ 'http.routes': expect.any(String) }),
    });
    expect(JSON.stringify(described)).not.toContain(plugin.secret);

    const router = httpServiceMock.createRouter();
    registerIntrospectionRoute(router, () => ({
      host: testDescriptor,
      plugins: [plugin],
      refused: [{ id: 'bad', source: '/x/manifest.json', problems: ['protocol: must be ...'] }],
    }));
    const [config, handler] = router.get.mock.calls[0];
    expect(config).toMatchObject({
      path: INTROSPECTION_PATH,
      security: { authz: { requiredPrivileges: ['superuser'] } },
    });
    const response = httpServerMock.createResponseFactory();
    await handler({} as any, httpServerMock.createKibanaRequest(), response);
    expect(response.ok.mock.calls[0][0]!.body).toMatchObject({
      plugins: [expect.objectContaining({ id: testPluginManifest.id })],
      refused: [expect.objectContaining({ id: 'bad' })],
    });
  });
});
