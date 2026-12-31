/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { satisfies, type HostDescriptor } from './satisfies';
import { createManifest } from './test_fixtures';

const host: HostDescriptor = {
  sdk: { http: [1], notifications: [1, 2] },
  shared: { react: '18.2.0', '@elastic/eui': '124.1.0' },
};

describe('satisfies', () => {
  it('is compatible when every module and shared dependency matches', () => {
    expect(satisfies(createManifest(), host)).toEqual({ compatible: true, sdk: [], shared: [] });
  });

  it('accepts any major the host lists for a module', () => {
    const manifest = createManifest({ sdk: { requires: { notifications: 2 } } });
    expect(satisfies(manifest, host).compatible).toBe(true);
  });

  it('reports SDK modules the host does not provide', () => {
    const manifest = createManifest({ sdk: { requires: { workflows: 1 } } });
    expect(satisfies(manifest, host)).toEqual({
      compatible: false,
      sdk: [{ module: 'workflows', required: 1, provided: [], reason: 'missing' }],
      shared: [],
    });
  });

  it('distinguishes a host that is too old from a remote that is too old', () => {
    const tooNew = createManifest({ sdk: { requires: { http: 2 } } });
    expect(satisfies(tooNew, host).sdk).toEqual([
      { module: 'http', required: 2, provided: [1], reason: 'hostTooOld' },
    ]);

    const tooOld = createManifest({ sdk: { requires: { http: 1 } } });
    expect(satisfies(tooOld, { ...host, sdk: { http: [2, 3] } }).sdk).toEqual([
      { module: 'http', required: 1, provided: [2, 3], reason: 'remoteTooOld' },
    ]);
  });

  it('reports shared dependencies that are missing or out of range', () => {
    const manifest = createManifest({
      shared: { react: '^18.2.0', '@elastic/eui': '^125.0.0', 'react-router-dom': '^5.3.4' },
    });
    expect(satisfies(manifest, host)).toEqual({
      compatible: false,
      sdk: [],
      shared: [
        { name: '@elastic/eui', range: '^125.0.0', provided: '124.1.0', reason: 'outOfRange' },
        { name: 'react-router-dom', range: '^5.3.4', reason: 'missing' },
      ],
    });
  });

  it('matches prerelease host versions', () => {
    const manifest = createManifest({ shared: { react: '^18.2.0' } });
    const result = satisfies(manifest, { ...host, shared: { react: '18.3.0-canary.1' } });
    expect(result.compatible).toBe(true);
  });
});
