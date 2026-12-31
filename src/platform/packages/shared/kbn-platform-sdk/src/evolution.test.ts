/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { declaresFeature, featureSince, type VersionedFeature } from './features';
import {
  canonicalJson,
  checkRollingUpgradeRules,
  codePointLength,
  validateManifest,
  type PluginManifest,
} from './manifest';
import Fs from 'fs';
import Path from 'path';
import { createHash } from 'crypto';
import { negotiate } from './negotiate';
import type { HostDescriptor } from './protocol';

const host: HostDescriptor = {
  protocol: [1],
  modules: { 'savedObjects.client': ['2.0', '1.1'], 'http.routes': ['1.1'] },
  info: { kibanaVersion: '9.4.0', buildFlavor: 'traditional', dev: false, instanceId: 'k' },
};

const manifest = (overrides: Partial<PluginManifest> = {}): PluginManifest => ({
  id: 'demo',
  version: '1.0.0',
  protocol: 1,
  needs: {},
  contributes: {},
  ...overrides,
});

describe('versioned features across majors', () => {
  const feature: VersionedFeature = { module: 'm', since: '1.1', feature: 'f' };

  it('keeps a feature in later majors from x.0, unless a major dropped or re-added it', () => {
    expect(featureSince(feature, 1)).toBe('1.1');
    expect(featureSince(feature, 2)).toBe('2.0');
    expect(featureSince(feature, 0)).toBeUndefined();
    expect(featureSince({ ...feature, removedInMajors: [3] }, 3)).toBeUndefined();
    expect(featureSince({ ...feature, sinceByMajor: { 3: '3.2' } }, 3)).toBe('3.2');
  });

  it('lets a plugin on major 2 use a feature introduced in 1.1 (savedObjectTypeAccess)', () => {
    expect(declaresFeature({ 'savedObjects.client': '1.0' }, 'savedObjectTypeAccess')).toBe(false);
    expect(declaresFeature({ 'savedObjects.client': '1.1' }, 'savedObjectTypeAccess')).toBe(true);
    expect(declaresFeature({ 'savedObjects.client': '2.0' }, 'savedObjectTypeAccess')).toBe(true);
  });
});

describe('negotiation with 2 majors served', () => {
  it('gives each plugin the major it was built for, and names the versions when none fits', () => {
    const v1 = negotiate(manifest({ needs: { 'savedObjects.client': '1.0' } }), host);
    const v2 = negotiate(manifest({ needs: { 'savedObjects.client': '2.0' } }), host);
    expect(v1).toMatchObject({ ok: true, modules: { 'savedObjects.client': '1.1' } });
    expect(v2).toMatchObject({ ok: true, modules: { 'savedObjects.client': '2.0' } });
    const dropped = negotiate(manifest({ needs: { 'savedObjects.client': '1.0' } }), {
      ...host,
      modules: { 'savedObjects.client': ['2.0'] },
    });
    expect(dropped).toMatchObject({
      ok: false,
      reasons: ['plugin needs savedObjects.client@1.0, host serves savedObjects.client@2.0'],
    });
  });

  it('reports a protocol mismatch (the manifest schema accepts any positive protocol)', () => {
    const future = manifest({ protocol: 2 });
    expect(validateManifest(future)).toEqual([]);
    expect(negotiate(future, host)).toMatchObject({
      ok: false,
      protocolMismatch: { plugin: 2, host: [1] },
    });
  });

  it('does not throw on manifests that are not even objects', () => {
    expect(negotiate(undefined as unknown as PluginManifest, host).ok).toBe(false);
    expect(negotiate({ protocol: 1, needs: 'x' } as unknown as PluginManifest, host).ok).toBe(true);
  });
});

describe('manifest identity', () => {
  it('ignores key order and whitespace', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 'x' }] })).toBe('{"a":[{"c":"x","d":2}],"b":1}');
    expect(canonicalJson({ a: 1 })).toBe(canonicalJson(JSON.parse('{ "a" : 1 }')));
  });
});

describe('canonical JSON (RFC 8785 JCS)', () => {
  const { vectors } = JSON.parse(
    Fs.readFileSync(Path.resolve(__dirname, '../spec/examples/canonical_json/vectors.json'), 'utf8')
  ) as { vectors: Array<{ name: string; input: string; canonical: string; sha256: string }> };

  it.each(vectors)('$name', ({ input, canonical, sha256 }) => {
    expect(canonicalJson(JSON.parse(input))).toBe(canonical);
    expect(`sha256:${createHash('sha256').update(canonical, 'utf8').digest('hex')}`).toBe(sha256);
  });

  it('matches the outputs printed in RFC 8785', () => {
    expect(vectors[0].canonical).toBe(
      '{"\\r":"Carriage Return","1":"One","\u0080":"Control","\u00f6":"Latin Small Letter O With Diaeresis","\u20ac":"Euro Sign","\ud83d\ude00":"Emoji: Grinning Face","\ufb33":"Hebrew Letter Dalet With Dagesh"}'
    );
    expect(vectors[1].canonical).toBe(
      '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"\u20ac$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}'
    );
  });
});

describe('string lengths', () => {
  it('count Unicode code points, as JSON Schema does', () => {
    expect(codePointLength('\u{1F600}')).toBe(1);
    expect('\u{1F600}'.length).toBe(2);
  });
});

describe('rolling upgrade rule (R10)', () => {
  /** Attribute schema with `properties` and `required` attribute names. */
  const attributes = (properties: string[], required: string[]) => ({
    type: 'object' as const,
    properties: Object.fromEntries(properties.map((name) => [name, { type: 'string' as const }])),
    required,
  });
  /** A type whose model versions have the given attribute schemas, in order from 1. */
  const typed = (...schemas: Array<ReturnType<typeof attributes>>) =>
    manifest({
      needs: { 'savedObjects.types': '1.0' },
      contributes: {
        savedObjectTypes: [
          {
            name: 'demo-item',
            namespaceType: 'single',
            mappings: { properties: { a: { type: 'keyword' }, b: { type: 'keyword' } } },
            modelVersions: Object.fromEntries(
              schemas.map((schema, index) => [
                String(index + 1),
                { changes: [], schemas: { attributes: schema } },
              ])
            ),
          },
        ],
      },
    });

  it('accepts the 2-step sequence: optional in 1 model version, required in the next', () => {
    expect(
      checkRollingUpgradeRules(
        typed(
          attributes(['a'], ['a']),
          attributes(['a', 'b'], ['a']),
          attributes(['a', 'b'], ['a', 'b'])
        )
      )
    ).toEqual([]);
    // The reviewer's case: `kind` optional in model version 2, required in 3.
    expect(
      checkRollingUpgradeRules(
        typed(attributes(['a', 'b'], ['a']), attributes(['a', 'b'], ['a', 'b']))
      )
    ).toEqual([]);
  });

  it('refuses the 1-step sequence: required in the model version that adds it', () => {
    const problems = checkRollingUpgradeRules(
      typed(attributes(['a'], ['a']), attributes(['a', 'b'], ['a', 'b']))
    );
    expect(problems).toEqual([
      expect.stringContaining(
        'model version 2 requires "b", which model version 1 does not declare in schemas.attributes.properties'
      ),
    ]);
    expect(problems[0]).toContain(
      'declare it as optional in 1 model version and require it in the next'
    );
  });

  it('does not apply to model version 1', () => {
    expect(checkRollingUpgradeRules(typed(attributes(['a', 'b'], ['a', 'b'])))).toEqual([]);
  });
});
