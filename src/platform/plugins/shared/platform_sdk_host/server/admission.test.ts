/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { MODULE_CATALOG, type HostDescriptor, type PluginManifest } from '@kbn/platform-sdk';
import { Admission } from './admission';

const host: HostDescriptor = {
  protocol: [1],
  modules: Object.fromEntries(
    MODULE_CATALOG.filter((entry) => entry.status === 'implemented').map((entry) => [
      entry.name,
      [...entry.versions],
    ])
  ),
  info: { kibanaVersion: '9.4.0', buildFlavor: 'traditional', dev: true, instanceId: 'k1' },
};

const remote = { trust: { kind: 'remote' as const, allowPermissions: [] }, label: 'remote.json' };
const shell = { trust: { kind: 'bundled' as const }, label: 'registerPlugin' };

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
    expect(admission.check(first, shell, host).problems).toEqual([]);
    admission.claim(first);
    const result = admission.check(
      manifest('beta', {
        savedObjectTypes: [soType('alpha-thing')],
        featureFlags: [{ key: 'alpha.flag', type: 'boolean', fallback: false }],
      }),
      shell,
      host
    );
    expect(result.problems).toEqual([
      'saved object type "alpha-thing" is already registered by SDK plugin "alpha"',
      'feature flag "alpha.flag" is already registered by SDK plugin "alpha"',
    ]);
    expect(admission.check(first, shell, host)).toMatchObject({
      ok: false,
      problems: ['plugin id "alpha" is already registered'],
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
    const asRemote = admission.check(manifest('evilprobe', contributes), remote, host);
    expect(asRemote.problems).toEqual([
      expect.stringContaining(
        `names outside the plugin's namespace (evilprobe followed by ":", "-", "_" or "."): ` +
          `saved object type "config", telemetry event type "click", feature flag "nightshift.multiSpace.enabled"`
      ),
    ]);
    expect(asRemote.ok).toBe(false);
    const asShell = admission.check(manifest('evilprobe', contributes), shell, host);
    expect(asShell.problems).toEqual([]);
    expect(asShell.ok).toBe(true);
    expect(asShell.warnings).toEqual([expect.stringContaining('ships with Kibana')]);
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
      admission.check(
        manifest('p', { routes: [route('/api/p/x'), route('/internal/p')] }),
        remote,
        host
      ).problems
    ).toEqual([]);
    expect(
      admission.check(manifest('p', { routes: [route('/api/security/x')] }), remote, host).problems
    ).toEqual([expect.stringContaining('/api/security/x')]);
  });

  it('refuses structurally invalid manifests with the schema problems', () => {
    const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
    const result = admission.check({ id: 'x' }, remote, host);
    expect(result.ok).toBe(false);
    expect(result.problems.length).toBeGreaterThan(0);
  });

  it('warns when a task timeout is cut by maxScopeLifetime', () => {
    const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
    const result = admission.check(
      manifest('p', { tasks: [{ type: 'p:long', title: 'Long', timeout: '1h' }] }),
      shell,
      host
    );
    expect(result.problems).toEqual([]);
    expect(result.warnings).toEqual([expect.stringContaining('maxScopeLifetime')]);
  });

  it('answers a manifest for a newer protocol with the versions, not schema errors', () => {
    const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
    const result = admission.check(
      { ...manifest('future'), protocol: 2, newProtocolField: { a: 1 } },
      remote,
      host
    );
    expect(result.problems).toEqual([]);
    expect(result.negotiation).toMatchObject({
      ok: false,
      protocolMismatch: { plugin: 2, host: [1] },
      reasons: ['plugin speaks protocol 2, host serves 1'],
    });
  });

  it('answers a manifest using a newer module minor with the versions, not schema errors', () => {
    const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
    const newer = {
      ...manifest('future'),
      needs: { 'http.routes': '1.9' },
      contributes: {
        routes: [
          {
            id: 'r',
            method: 'get',
            path: '/api/future/r',
            security: { authz: { enabled: false, reason: 'test' } },
            fieldFromHttpRoutes19: true,
          },
        ],
      },
    };
    const result = admission.check(newer, remote, host);
    expect(result.ok).toBe(false);
    expect(result.negotiation).toMatchObject({
      ok: false,
      unsupportedVersions: [{ module: 'http.routes', needed: '1.9', served: ['1.1'] }],
    });
    // Same protocol, so the host still checks what it understands; the newer field shows up.
    expect(result.problems).toEqual([expect.stringContaining('fieldFromHttpRoutes19')]);
  });

  it('checks everything else when a need does not negotiate (R1)', () => {
    const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
    const fields = Object.fromEntries(
      Array.from({ length: 1600 }, (_, i) => [`f${i}`, { type: 'keyword' as const }])
    );
    const evil = (needs: Record<string, string>) => ({
      ...manifest('evil'),
      needs,
      contributes: {
        routes: [
          {
            id: 'r',
            method: 'get' as const,
            path: '/api/nightshift_sources/hijack',
            security: { authz: { enabled: false as const, reason: 'x' } },
          },
        ],
        savedObjectTypes: [
          {
            name: 'config',
            namespaceType: 'single' as const,
            mappings: { dynamic: false as const, properties: fields },
          },
        ],
      },
    });
    const base = { 'http.routes': '1.0', 'savedObjects.types': '1.0' };
    const known = admission.check(evil(base), remote, host);
    const future = admission.check(evil({ ...base, futureModule: '1.0' }), remote, host);
    expect(known.ok).toBe(false);
    expect(future.ok).toBe(false);
    expect(future.negotiation.ok).toBe(false);
    expect(known.problems.length).toBeGreaterThanOrEqual(3);
    // An unknown need hides nothing: the field limit, the namespace and the route are all reported.
    expect(future.problems).toEqual(known.problems);
    expect(future.problems).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^R4: /),
        expect.stringContaining("names outside the plugin's namespace"),
        expect.stringContaining('/api/nightshift_sources/hijack'),
      ])
    );
  });

  it('accepts x- extension fields at the top level and in contributes', () => {
    const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
    const result = admission.check(
      { ...manifest('ext'), 'x-build': { commit: 'abc' }, contributes: { 'x-tool': [1] } },
      remote,
      host
    );
    expect(result.problems).toEqual([]);
  });

  it('reports every category of problems at once', () => {
    const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
    admission.claim(manifest('alpha', { savedObjectTypes: [soType('alpha-thing')] }));
    const result = admission.check(
      {
        ...manifest('beta', {
          savedObjectTypes: [soType('alpha-thing'), soType('config')],
          tasks: [{ type: 'other:task', title: 'Task' }],
        }),
      },
      remote,
      host
    );
    expect(result.problems).toEqual([
      expect.stringMatching(/^R3: task type "other:task"/),
      'saved object type "alpha-thing" is already registered by SDK plugin "alpha"',
      expect.stringContaining(`names outside the plugin's namespace`),
    ]);
  });

  it('refuses a new required attribute in a model version for remotes and warns for shells', () => {
    const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
    const attributes = (required: string[]) => ({
      type: 'object' as const,
      properties: Object.fromEntries(required.map((name) => [name, { type: 'string' as const }])),
      required,
    });
    const typed = manifest('gamma', {
      savedObjectTypes: [
        {
          ...soType('gamma-item'),
          mappings: { properties: { title: { type: 'keyword' }, color: { type: 'keyword' } } },
          modelVersions: {
            '1': { changes: [], schemas: { attributes: attributes(['title']) } },
            '2': {
              changes: [
                { type: 'mappings_addition', addedMappings: { color: { type: 'keyword' } } },
              ],
              schemas: { attributes: attributes(['title', 'color']) },
            },
          },
        },
      ],
    });
    expect(admission.check(typed, remote, host).problems).toEqual([
      expect.stringContaining(
        'R10: saved object type "gamma-item" model version 2 requires "color", which model version 1 does not declare'
      ),
    ]);
    const asShell = admission.check(typed, shell, host);
    expect(asShell.problems).toEqual([]);
    expect(asShell.warnings).toEqual([expect.stringContaining('R10:')]);
  });

  it('refuses registry names over the length caps, counting code points', () => {
    const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
    const long = `delta-${'x'.repeat(100)}`;
    expect(
      admission.check(manifest('delta', { savedObjectTypes: [soType(long)] }), remote, host)
        .problems
    ).toEqual([expect.stringContaining('must be at most 100 characters')]);
    // 256 emoji are 512 UTF-16 code units and 256 code points: within the flag key cap.
    const flag = `delta.${'\u{1F600}'.repeat(250)}`;
    expect(
      admission.check(
        manifest('delta', { featureFlags: [{ key: flag, type: 'boolean', fallback: false }] }),
        remote,
        host
      ).problems
    ).toEqual([]);
  });

  describe('a release loaded from manifestPath (R2)', () => {
    const route = (path: string, method: 'get' | 'post' = 'get') => ({
      id: `${method}${path.replace(/\W/g, '')}`,
      method,
      path,
      security: { authz: { enabled: false as const, reason: 'test' } },
    });
    const withNeeds = (m: PluginManifest): PluginManifest => ({
      ...m,
      needs: { ...m.needs, elasticsearch: '1.0', 'savedObjects.client': '1.0' },
    });
    const bundled: PluginManifest = {
      ...withNeeds(
        manifest('shelled', {
          routes: [route('/internal/legacy/things')],
          savedObjectTypes: [soType('legacy-thing')],
        })
      ),
      permissions: ['elasticsearch.internalUser'],
    };
    const release = (allowPermissions?: string[]) => ({
      trust: {
        kind: 'release' as const,
        baseline: bundled,
        ...(allowPermissions ? { allowPermissions } : {}),
      },
      label: '/releases/shelled/manifest.json',
    });

    it('accepts what the bundled manifest already had, with warnings', () => {
      const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
      const result = admission.check(bundled, release(), host);
      expect(result.problems).toEqual([]);
      expect(result.ok).toBe(true);
      expect(result.warnings).toEqual([
        expect.stringContaining('allowed because the manifest bundled with Kibana has it'),
      ]);
    });

    it('refuses a permission the bundled manifest did not have, unless the operator allows it', () => {
      const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
      const escalated = {
        ...bundled,
        permissions: ['elasticsearch.internalUser', 'savedObjects.internalUser'],
      };
      expect(admission.check(escalated, release(), host).problems).toEqual([
        expect.stringContaining(
          'permissions the operator did not allow (platformSdkHost.placement.shelled.' +
            'allowPermissions, or else the permissions of the bundled manifest): ' +
            'savedObjects.internalUser'
        ),
      ]);
      const allowed = admission.check(
        escalated,
        release(['elasticsearch.internalUser', 'savedObjects.internalUser']),
        host
      );
      expect(allowed.problems).toEqual([]);
      // An explicit list replaces the baseline: anything not listed is refused.
      expect(admission.check(bundled, release([]), host).problems).toEqual([
        expect.stringContaining('elasticsearch.internalUser'),
      ]);
    });

    it('refuses routes outside the plugin paths that the bundled manifest did not have', () => {
      const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
      const moved = manifest('shelled', {
        routes: [
          route('/internal/legacy/things'),
          route('/api/shelled/new'),
          route('/api/status'),
          route('/internal/legacy/things', 'post'),
        ],
      });
      expect(admission.check(moved, release(), host).problems).toEqual([
        expect.stringContaining('(got GET /api/status, POST /internal/legacy/things)'),
      ]);
    });

    it('refuses new names outside the namespace and new R10 violations', () => {
      const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
      const renamed = manifest('shelled', {
        savedObjectTypes: [soType('legacy-thing'), soType('other-thing')],
      });
      const result = admission.check(renamed, release(), host);
      expect(result.problems).toEqual([
        expect.stringContaining(
          `names outside the plugin's namespace (shelled followed by ":", "-", "_" or "."): saved object type "other-thing"`
        ),
      ]);
      expect(result.warnings).toEqual([
        expect.stringContaining('saved object type "legacy-thing"'),
      ]);
    });

    it('holds a release without a readable bundled manifest to every rule', () => {
      const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
      const result = admission.check(
        bundled,
        { trust: { kind: 'release' as const }, label: '/r.json' },
        host
      );
      expect(result.problems).toEqual([
        expect.stringContaining("names outside the plugin's namespace"),
        expect.stringContaining('/internal/legacy/things'),
        expect.stringContaining('elasticsearch.internalUser'),
      ]);
    });
  });

  it('refuses a remote permission the operator did not allow', () => {
    const admission = new Admission({ maxScopeLifetimeMs: 600_000 });
    const asking = {
      ...manifest('asker'),
      needs: { ...manifest('asker').needs, elasticsearch: '1.0' },
      permissions: ['elasticsearch.internalUser'],
    };
    expect(admission.check(asking, remote, host).problems).toEqual([
      expect.stringContaining(
        '(platformSdkHost.remotes[].allowPermissions): elasticsearch.internalUser'
      ),
    ]);
    expect(
      admission.check(
        asking,
        { trust: { kind: 'remote', allowPermissions: ['elasticsearch.internalUser'] }, label: 'r' },
        host
      ).ok
    ).toBe(true);
  });
});
