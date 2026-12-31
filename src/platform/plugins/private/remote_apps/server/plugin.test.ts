/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { createHash } from 'crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { coreMock } from '@kbn/core/server/mocks';
import type { RemoteAppsRegistry } from '../common';
import { REGISTRY_UI_SETTING } from '../common';
import { RemoteAppsPlugin, onlyValue } from './plugin';

const registry: RemoteAppsRegistry = {
  remotes: [{ manifest: { id: 'helloRemote' }, buildId: '0123456789abcdef' }],
  allowIncompatible: [],
};

describe('RemoteAppsPlugin (server)', () => {
  it('does nothing when no remotes are configured', () => {
    const context = coreMock.createPluginInitializerContext({ paths: [], allowIncompatible: [] });
    const core = coreMock.createSetup();
    new RemoteAppsPlugin(context).setup(core);
    expect(core.uiSettings.register).not.toHaveBeenCalled();
    expect(core.http.createRouter).not.toHaveBeenCalled();
  });

  it('does nothing when no configured remote is usable', () => {
    const context = coreMock.createPluginInitializerContext({
      paths: ['/does/not/exist'],
      allowIncompatible: [],
    });
    const core = coreMock.createSetup();
    expect(() => new RemoteAppsPlugin(context).setup(core)).not.toThrow();
    expect(core.uiSettings.register).not.toHaveBeenCalled();
  });

  it('registers the route and a setting that accepts only the registered value', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'remote-apps-plugin-')));
    try {
      writeFileSync(join(dir, 'bundle.js'), 'code');
      writeFileSync(
        join(dir, 'manifest.json'),
        JSON.stringify({
          id: 'helloRemote',
          version: '1.0.0',
          protocol: 1,
          title: 'Hello',
          needs: {},
          shared: {},
          contributes: { app: { id: 'helloRemote', title: 'Hello' } },
          bundle: {
            entry: 'bundle.js',
            files: {
              'bundle.js': `sha512-${createHash('sha512').update('code').digest('base64')}`,
            },
          },
        })
      );
      const context = coreMock.createPluginInitializerContext({
        paths: [dir],
        allowIncompatible: ['helloRemote'],
      });
      const core = coreMock.createSetup();
      new RemoteAppsPlugin(context).setup(core);

      const [[settings]] = core.uiSettings.register.mock.calls;
      const setting = settings[REGISTRY_UI_SETTING];
      expect(setting).toMatchObject({ readonly: true, readonlyMode: 'strict' });
      const value = setting.value as RemoteAppsRegistry;
      expect(value.allowIncompatible).toEqual(['helloRemote']);
      expect(value.remotes.map(({ manifest }) => (manifest as { id: string }).id)).toEqual([
        'helloRemote',
      ]);
      expect(() => setting.schema.validate(value)).not.toThrow();
      expect(() => setting.schema.validate({ ...value, remotes: [] })).toThrow();
      expect(core.http.createRouter).toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('onlyValue', () => {
  // The injection from the review (U2): a space-level settings writer replaced every remote with
  // its own manifest pointing at another remote's file.
  const injected = {
    sharedVersions: { react: '18.2.0', '@elastic/eui': '999.0.0' },
    manifests: [
      {
        id: 'probeLate',
        version: '0.0.0-injected',
        app: { id: 'injectedApp', title: 'Injected' },
        bundle: { entry: '../1.0.0/bundle.js' },
      },
    ],
  };

  it('refuses any other value, so core rejects the write and drops it when reading', () => {
    const schema = onlyValue(registry);
    expect(() => schema.validate(JSON.parse(JSON.stringify(registry)))).not.toThrow();
    expect(() => schema.validate(injected)).toThrow(
      'remoteApps:registry is set by the Kibana server and cannot be changed'
    );
    expect(() => schema.validate({ ...registry, allowIncompatible: ['helloRemote'] })).toThrow();
  });
});
