/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { RemoteAppRegistry } from '@kbn/platform-sdk-browser';
import { defineRemoteApp } from '@kbn/platform-sdk-browser';
import { loadRemoteApp } from './load_remote_app';

const lastScript = () => {
  const scripts = document.head.querySelectorAll('script');
  return scripts[scripts.length - 1];
};

const remote = { mount: () => () => {} };

describe('loadRemoteApp', () => {
  afterEach(() => {
    document.head.innerHTML = '';
  });

  it('injects the bundle once and resolves with what it defines', async () => {
    const first = loadRemoteApp('a', '/bundles/a.js');
    const second = loadRemoteApp('a', '/bundles/a.js');
    expect(document.head.querySelectorAll('script')).toHaveLength(1);
    expect(lastScript().src).toContain('/bundles/a.js');

    // what the bundle does when it runs
    defineRemoteApp('a', remote);
    lastScript().dispatchEvent(new Event('load'));

    await expect(first).resolves.toBe(remote);
    await expect(second).resolves.toBe(remote);
    // later mounts reuse the defined app without loading again
    await expect(loadRemoteApp('a', '/bundles/a.js')).resolves.toBe(remote);
    expect(document.head.querySelectorAll('script')).toHaveLength(1);
  });

  it('fails when the script cannot be loaded, and can be retried', async () => {
    const failed = loadRemoteApp('b', '/bundles/b.js');
    lastScript().dispatchEvent(new Event('error'));
    await expect(failed).rejects.toThrow('Failed to load /bundles/b.js');
    expect(document.head.querySelectorAll('script')).toHaveLength(0);

    const retried = loadRemoteApp('b', '/bundles/b.js');
    defineRemoteApp('b', remote);
    await expect(retried).resolves.toBe(remote);
  });

  it('fails when the bundle does not define the expected id', async () => {
    const loading = loadRemoteApp('c', '/bundles/c.js');
    lastScript().dispatchEvent(new Event('load'));
    await expect(loading).rejects.toThrow('/bundles/c.js loaded but did not define remote app "c"');
  });

  it('rejects a second definition of the same id', () => {
    loadRemoteApp('d', '/bundles/d.js');
    const registry = (window as unknown as { __kbnRemoteApps__: RemoteAppRegistry })
      .__kbnRemoteApps__;
    registry.define('d', remote);
    expect(() => registry.define('d', remote)).toThrow('Remote app "d" is already defined');
  });
});
