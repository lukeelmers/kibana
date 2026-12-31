/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { PluginManifest } from '@kbn/platform-sdk';
import { definePlugin } from '@kbn/platform-sdk-node';

const noAuthz = { authz: { enabled: false as const, reason: 'test fixture' } };

export const testPluginManifest: PluginManifest = {
  id: 'sdkTestFixture',
  version: '1.0.0',
  protocol: 1,
  needs: { 'http.routes': '1.0', identity: '1.0', licensing: '1.0', elasticsearch: '1.0' },
  contributes: {
    routes: [
      { id: 'echo', method: 'post', path: '/api/sdk_test_fixture/echo', security: noAuthz },
      { id: 'whoami', method: 'get', path: '/api/sdk_test_fixture/whoami', security: noAuthz },
      { id: 'pid', method: 'get', path: '/api/sdk_test_fixture/pid', security: noAuthz },
      { id: 'crash', method: 'post', path: '/api/sdk_test_fixture/crash', security: noAuthz },
      { id: 'date', method: 'get', path: '/api/sdk_test_fixture/date', security: noAuthz },
      { id: 'boom', method: 'get', path: '/api/sdk_test_fixture/boom', security: noAuthz },
      { id: 'slow', method: 'get', path: '/api/sdk_test_fixture/slow', security: noAuthz },
      { id: 'internal', method: 'get', path: '/api/sdk_test_fixture/internal', security: noAuthz },
      { id: 'headers', method: 'get', path: '/api/sdk_test_fixture/headers', security: noAuthz },
      {
        id: 'validated',
        method: 'post',
        path: '/api/sdk_test_fixture/validated',
        security: noAuthz,
      },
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
            body: {
              body: request.body,
              principal: scope.principal,
              license: scope.license ?? null,
              locale: scope.locale,
              kind: scope.kind,
            },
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
        // Waits until the host aborts the scope, then reports how it ended.
        slow: async (_request, scope, response) => {
          await new Promise((resolve) => scope.signal.addEventListener('abort', resolve));
          return response.ok({ body: { aborted: scope.signal.aborted } });
        },
        // The manifest does not declare elasticsearch.internalUser: the host must refuse this.
        internal: async (_request, scope, response) => {
          const result = await scope.elasticsearch.asInternalUser.info();
          return response.ok({ body: result });
        },
        validated: {
          validate: {
            body: {
              validate: (value: unknown) => {
                if (typeof (value as { n?: unknown })?.n !== 'number') {
                  throw new Error('[n]: expected value of type [number]');
                }
                return value as { n: number };
              },
            },
          },
          handler: async (request, _scope, response) =>
            response.ok({ body: { n: request.body.n } }),
        },
        headers: async (request, _scope, response) =>
          response.ok({
            body: { headers: request.headers },
            headers: { etag: '"1"', 'set-cookie': 'sid=evil', 'x-custom': '1' },
          }),
      },
    };
  },
});
