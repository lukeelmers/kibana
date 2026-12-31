/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { PluginManifest } from '@kbn/platform-sdk';
import { Admission } from './admission';

const remote = { remote: true, label: 'remote.json' };
const shell = { remote: false, label: 'registerPlugin' };

const manifest = (id: string, contributes: PluginManifest['contributes'] = {}): PluginManifest => ({
  id,
  version: '1.0.0',
  protocol: 1,
  needs: {
    'http.routes': '1.0',
    'savedObjects.types': '1.0',
    tasks: '1.0',
    telemetry: '1.0',
    featureFlags: '1.0',
  },
  contributes,
});

const soType = (name: string) => ({
  name,
  namespaceType: 'single' as const,
  mappings: { properties: {} },
});

describe('Admission', () => {
  it('refuses names another SDK plugin registered', () => {
    const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
    const first = manifest('alpha', {
      savedObjectTypes: [soType('alpha-thing')],
      featureFlags: [{ key: 'alpha.flag', type: 'boolean', fallback: false }],
    });
    expect(admission.check(first, shell).problems).toEqual([]);
    admission.claim(first);
    const result = admission.check(
      manifest('beta', {
        savedObjectTypes: [soType('alpha-thing')],
        featureFlags: [{ key: 'alpha.flag', type: 'boolean', fallback: false }],
      }),
      shell
    );
    expect(result.problems).toEqual([
      'saved object type "alpha-thing" is already registered by SDK plugin "alpha"',
      'feature flag "alpha.flag" is already registered by SDK plugin "alpha"',
    ]);
    expect(admission.check(first, shell)).toMatchObject({
      problems: ['plugin id "alpha" is already registered'],
      routesRegistrable: false,
    });
  });

  it('holds remotes to the naming rule and logs it for plugins with a shell', () => {
    const contributes = {
      savedObjectTypes: [soType('config')],
      telemetryEvents: [{ eventType: 'click', schema: {} }],
      featureFlags: [
        { key: 'nightshift.multiSpace.enabled', type: 'boolean' as const, fallback: false },
      ],
    };
    const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
    const asRemote = admission.check(manifest('evilprobe', contributes), remote);
    expect(asRemote.problems).toEqual([
      expect.stringContaining(
        `names outside the plugin's namespace (evilprobe followed by ":", "-", "_" or "."): ` +
          `saved object type "config", telemetry event type "click", feature flag "nightshift.multiSpace.enabled"`
      ),
    ]);
    expect(asRemote.routesRegistrable).toBe(true);
    const asShell = admission.check(manifest('evilprobe', contributes), shell);
    expect(asShell.problems).toEqual([]);
    expect(asShell.warnings).toEqual([expect.stringContaining('Kibana shell')]);
  });

  it('keeps remote routes under the plugin paths', () => {
    const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
    const route = (path: string) => ({
      id: path.replace(/\W/g, ''),
      method: 'get' as const,
      path,
      security: { authz: { enabled: false as const, reason: 'test' } },
    });
    expect(
      admission.check(manifest('p', { routes: [route('/api/p/x'), route('/internal/p')] }), remote)
        .problems
    ).toEqual([]);
    expect(
      admission.check(manifest('p', { routes: [route('/api/security/x')] }), remote).problems
    ).toEqual([expect.stringContaining('/api/security/x')]);
  });

  it('marks structurally invalid manifests as not even routable', () => {
    const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
    expect(admission.check({ id: 'x' }, remote).routesRegistrable).toBe(false);
  });

  it('warns when a task timeout is cut by maxScopeLifetime', () => {
    const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
    const result = admission.check(
      manifest('p', { tasks: [{ type: 'p:long', title: 'Long', timeout: '1h' }] }),
      shell
    );
    expect(result.problems).toEqual([]);
    expect(result.warnings).toEqual([expect.stringContaining('maxScopeLifetime')]);
  });
});
