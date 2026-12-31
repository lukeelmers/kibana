/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { createHash } from 'crypto';
import { httpServerMock, httpServiceMock } from '@kbn/core/server/mocks';
import type { LoadedRemoteApp } from './load_remote_apps';
import { registerBundleRoute } from './bundle_route';

const app: LoadedRemoteApp = {
  manifest: {
    id: 'helloRemote',
    version: '1.0.0',
    protocol: 1,
    title: 'Hello',
    needs: {},
    shared: {},
    contributes: { app: { id: 'helloRemote', title: 'Hello' } },
    bundle: {
      entry: 'bundle.js',
      files: { 'bundle.js': `sha512-${createHash('sha512').update('code').digest('base64')}` },
    },
  },
  dir: '/remotes/hello',
  buildId: '0123456789abcdef',
  files: new Map([
    ['bundle.js', { body: Buffer.from('code'), contentType: 'text/javascript; charset=utf-8' }],
  ]),
};

const setup = (immutableCaching: boolean) => {
  const router = httpServiceMock.createRouter();
  registerBundleRoute(router, [app], { immutableCaching });
  const [[config, handler]] = router.get.mock.calls;
  const call = async (params: Record<string, string>) => {
    const response = httpServerMock.createResponseFactory();
    await handler({} as never, httpServerMock.createKibanaRequest({ params }), response);
    return response;
  };
  return { config, call };
};

const params = (overrides: Record<string, string> = {}) => ({
  appId: 'helloRemote',
  version: '1.0.0',
  buildId: '0123456789abcdef',
  file: 'bundle.js',
  ...overrides,
});

describe('bundle route', () => {
  it('serves 1 path segment per file, so separators cannot reach the file system', () => {
    expect(setup(true).config.path).toBe('/remote_apps/bundles/{appId}/{version}/{buildId}/{file}');
  });

  it('serves a listed file from memory with an allowlisted type and private immutable caching', async () => {
    const response = await setup(true).call(params());
    expect(response.ok).toHaveBeenCalledWith({
      body: Buffer.from('code'),
      headers: {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'private, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
      },
    });
  });

  it('does not cache in development', async () => {
    const response = await setup(false).call(params());
    expect(response.ok.mock.calls[0][0]?.headers).toMatchObject({ 'cache-control': 'no-cache' });
  });

  it.each([
    ['an unlisted file', { file: 'manifest.json' }],
    ['a dotfile', { file: '.env' }],
    ['an html file', { file: 'page.html' }],
    ['a traversal', { file: '../outside-secret.txt' }],
    ['a prototype key', { file: '__proto__' }],
    ['a prototype app id', { appId: 'constructor' }],
    ['a wrong version', { version: '0.9.0' }],
    ['a wrong build id', { buildId: 'ffffffffffffffff' }],
    ['an unknown remote', { appId: 'other' }],
  ])('answers 404 for %s', async (_, overrides) => {
    const response = await setup(true).call(params(overrides));
    expect(response.notFound).toHaveBeenCalled();
    expect(response.ok).not.toHaveBeenCalled();
  });
});
