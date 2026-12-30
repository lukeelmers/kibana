/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { definePlugin, type PluginManifest } from '@kbn/platform-sdk';

const noAuthz = { authz: { enabled: false as const, reason: 'test fixture' } };

export const testPluginManifest: PluginManifest = {
  id: 'sdkTestFixture',
  version: '1.0.0',
  protocol: 1,
  needs: { 'http.routes': 1, identity: 1, logging: 1, licensing: 1 },
  contributes: {
    routes: [
      { id: 'echo', method: 'post', path: '/api/sdk_test_fixture/echo', security: noAuthz },
      { id: 'whoami', method: 'get', path: '/api/sdk_test_fixture/whoami', security: noAuthz },
      { id: 'pid', method: 'get', path: '/api/sdk_test_fixture/pid', security: noAuthz },
      { id: 'crash', method: 'post', path: '/api/sdk_test_fixture/crash', security: noAuthz },
      { id: 'date', method: 'get', path: '/api/sdk_test_fixture/date', security: noAuthz },
      { id: 'boom', method: 'get', path: '/api/sdk_test_fixture/boom', security: noAuthz },
    ],
  },
};

/** A small plugin used by the host tests, in every placement. */
export const testPlugin = definePlugin({
  manifest: testPluginManifest,
  setup(sdk) {
    sdk.logger.info('fixture setup');
    return {
      routes: {
        echo: async (request, scope, response) =>
          response.ok({
            body: { body: request.body, principal: scope.principal, license: scope.license ?? null },
          }),
        whoami: async (_request, scope, response) =>
          response.ok({ body: { user: await scope.identity.getCurrentUser() } }),
        pid: async (_request, _scope, response) => response.ok({ body: { pid: process.pid } }),
        crash: async (_request, scope, response) => {
          scope.logger.warn('crashing on purpose');
          setTimeout(() => process.exit(1), 20);
          return response.accepted({ body: { crashing: true } });
        },
        // Not JSON-serializable: the in-process backend must reject it.
        date: async (_request, _scope, response) => response.ok({ body: { when: new Date(0) } }),
        boom: async () => {
          throw new Error('handler failed');
        },
      },
    };
  },
});
