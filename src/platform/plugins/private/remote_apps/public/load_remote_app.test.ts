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
import { installRegistry, loadRemoteApp } from './load_remote_app';

const scripts = () => Array.from(document.head.querySelectorAll('script'));
const lastScript = () => scripts()[scripts().length - 1];

const remote = (id: string) => ({ id, needs: {} });
const app = { mount: () => () => {} };

/** What the browser does when it evaluates `script`: document.currentScript is set meanwhile. */
const evaluate = (script: HTMLScriptElement | null, body: () => void) => {
  const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'currentScript');
  Object.defineProperty(document, 'currentScript', { configurable: true, get: () => script });
  try {
    body();
  } finally {
    // @ts-expect-error restore the prototype getter
    delete document.currentScript;
    if (descriptor) Object.defineProperty(Document.prototype, 'currentScript', descriptor);
  }
};

const registry = () =>
  (window as unknown as { __kbnRemoteApps__: RemoteAppRegistry }).__kbnRemoteApps__;

describe('loadRemoteApp', () => {
  afterEach(() => {
    document.head.innerHTML = '';
  });

  it('injects the bundle once with its integrity value and resolves with what it defines', async () => {
    const first = loadRemoteApp('a', '/bundles/a.js', 'sha512-a');
    const second = loadRemoteApp('a', '/bundles/a.js', 'sha512-a');
    expect(scripts()).toHaveLength(1);
    expect(lastScript().src).toContain('/bundles/a.js');
    expect(lastScript().integrity).toBe('sha512-a');

    evaluate(lastScript(), () => defineRemoteApp(remote('a'), app));
    lastScript().dispatchEvent(new Event('load'));

    await expect(first).resolves.toBe(app);
    await expect(second).resolves.toBe(app);
    await expect(loadRemoteApp('a', '/bundles/a.js', 'sha512-a')).resolves.toBe(app);
    expect(scripts()).toHaveLength(1);
  });

  it('installs the registry as a non-writable global', () => {
    loadRemoteApp('ro', '/bundles/ro.js', 'sha512-ro');
    const descriptor = Object.getOwnPropertyDescriptor(window, '__kbnRemoteApps__');
    expect(descriptor).toMatchObject({ writable: false, configurable: false });
    expect(registry().protocol).toEqual([1]);
    expect(Object.isFrozen(registry())).toBe(true);
  });

  it('fails when the script cannot be loaded (or does not match its integrity), and can be retried', async () => {
    const failed = loadRemoteApp('b', '/bundles/b.js', 'sha512-b');
    lastScript().dispatchEvent(new Event('error'));
    await expect(failed).rejects.toThrow('Failed to load /bundles/b.js');
    expect(scripts()).toHaveLength(0);

    const retried = loadRemoteApp('b', '/bundles/b.js', 'sha512-b');
    evaluate(lastScript(), () => defineRemoteApp(remote('b'), app));
    await expect(retried).resolves.toBe(app);
  });

  it('fails when the bundle does not define the expected id', async () => {
    const loading = loadRemoteApp('c', '/bundles/c.js', 'sha512-c');
    lastScript().dispatchEvent(new Event('load'));
    await expect(loading).rejects.toThrow('/bundles/c.js loaded but did not define remote app "c"');
  });

  // U9: a bundle that claims another remote's id
  it('refuses a definition for another id, and fails that load', async () => {
    const squatter = loadRemoteApp('squat', '/bundles/squat.js', 'sha512-s');
    const script = lastScript();
    evaluate(script, () =>
      expect(() => defineRemoteApp(remote('victim'), app)).toThrow(
        '/bundles/squat.js tried to define remote app "victim"; it may only define "squat"'
      )
    );
    await expect(squatter).rejects.toThrow('tried to define remote app "victim"');

    // the victim still loads its own bundle
    const victim = loadRemoteApp('victim', '/bundles/victim.js', 'sha512-v');
    evaluate(lastScript(), () => defineRemoteApp(remote('victim'), app));
    await expect(victim).resolves.toBe(app);
  });

  it('refuses a definition made outside the evaluation of a host-loaded script', () => {
    loadRemoteApp('late', '/bundles/late.js', 'sha512-l');
    expect(() => evaluate(null, () => defineRemoteApp(remote('late'), app))).toThrow(
      'must be defined while its bundle is evaluated'
    );
    const foreign = document.createElement('script');
    expect(() => evaluate(foreign, () => defineRemoteApp(remote('late'), app))).toThrow(
      'must be defined while its bundle is evaluated'
    );
  });

  it('refuses another protocol and a definition without mount', async () => {
    const wrongProtocol = loadRemoteApp('p', '/bundles/p.js', 'sha512-p');
    evaluate(lastScript(), () =>
      expect(() => registry().define('p', app, 2)).toThrow('protocol 2')
    );
    await expect(wrongProtocol).rejects.toThrow('was built for protocol 2');

    const noMount = loadRemoteApp('m', '/bundles/m.js', 'sha512-m');
    evaluate(lastScript(), () =>
      expect(() => registry().define('m', {} as never, 1)).toThrow(
        'did not define a mount function'
      )
    );
    await expect(noMount).rejects.toThrow('did not define a mount function');
  });
});

describe('installRegistry', () => {
  it('refuses to load remotes when another script already owns the global', async () => {
    jest.isolateModules(() => {
      // a fresh copy of the module has its own registry object
      const fresh = jest.requireActual('./load_remote_app');
      expect(() => fresh.installRegistry()).toThrow(
        'window.__kbnRemoteApps__ is already defined by another script'
      );
    });
    expect(() => installRegistry()).not.toThrow();
  });
});
