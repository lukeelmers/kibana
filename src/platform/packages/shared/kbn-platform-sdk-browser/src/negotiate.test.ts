/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { negotiate, type HostDescriptor } from './negotiate';

const host: HostDescriptor = {
  protocol: [1],
  modules: { http: ['1.3'], notifications: ['2.0', '1.1'] },
  shared: { react: '18.2.0', '@elastic/eui': '124.1.0' },
};

const manifest = (overrides: Record<string, unknown> = {}) => ({
  protocol: 1,
  needs: { http: '1.0' },
  shared: { react: '^18.2.0' },
  ...overrides,
});

describe('negotiate', () => {
  it('returns the served version for every need', () => {
    expect(negotiate(manifest({ needs: { http: '1.2', notifications: '1.0' } }), host)).toEqual({
      ok: true,
      protocol: 1,
      modules: { http: '1.3', notifications: '1.1' },
    });
  });

  it('needs the same major and an equal or higher minor', () => {
    const result = negotiate(manifest({ needs: { http: '1.4', notifications: '3.0' } }), host);
    expect(result).toMatchObject({
      ok: false,
      unsupportedVersions: [
        { module: 'http', needed: '1.4', served: ['1.3'] },
        { module: 'notifications', needed: '3.0', served: ['2.0', '1.1'] },
      ],
      reasons: [
        'remote needs http@1.4, this Kibana serves http@1.3 (this Kibana is too old for it)',
        'remote needs notifications@3.0, this Kibana serves notifications@2.0, notifications@1.1 (this Kibana is too old for it)',
      ],
    });
  });

  it('reports a major the host no longer serves, including a gap between served majors', () => {
    const gapHost = { ...host, modules: { http: ['3.0', '1.0'] } };
    expect(negotiate(manifest({ needs: { http: '2.0' } }), gapHost)).toMatchObject({
      ok: false,
      reasons: [
        'remote needs http@2.0, this Kibana serves http@3.0, http@1.0 (this Kibana does not serve major 2)',
      ],
    });
    const newerHost = { ...host, modules: { http: ['3.0'] } };
    expect(negotiate(manifest({ needs: { http: '2.0' } }), newerHost)).toMatchObject({
      ok: false,
      reasons: [
        'remote needs http@2.0, this Kibana serves http@3.0 (this Kibana is too new for it)',
      ],
    });
  });

  it('reports missing modules, protocol and shared mismatches together', () => {
    const result = negotiate(
      manifest({
        protocol: 2,
        needs: { http: '1.0', workflows: '1.0' },
        shared: { react: '^18.2.0', '@elastic/eui': '^125.0.0', 'react-router-dom': '^5.3.4' },
      }),
      host
    );
    expect(result).toEqual({
      ok: false,
      modules: { http: '1.3' },
      protocolMismatch: { remote: 2, host: [1] },
      missingModules: ['workflows'],
      unsupportedVersions: [],
      sharedMismatches: [
        { name: '@elastic/eui', range: '^125.0.0', provided: '124.1.0' },
        { name: 'react-router-dom', range: '^5.3.4' },
      ],
      reasons: [
        'remote speaks protocol 2, this Kibana serves 1',
        'this Kibana does not serve SDK module "workflows"',
        'remote needs shared package @elastic/eui ^125.0.0; this Kibana provides 124.1.0',
        'remote needs shared package react-router-dom ^5.3.4; this Kibana does not share it',
      ],
    });
  });

  it('accepts a range that spans majors, in both skew directions', () => {
    const wide = manifest({ shared: { '@elastic/eui': '>=123.6.0 <125' } });
    expect(negotiate(wide, { ...host, shared: { '@elastic/eui': '123.6.0' } }).ok).toBe(true);
    expect(negotiate(wide, { ...host, shared: { '@elastic/eui': '124.1.0' } }).ok).toBe(true);
    expect(negotiate(wide, { ...host, shared: { '@elastic/eui': '125.0.0' } }).ok).toBe(false);
  });

  it('matches prerelease host versions', () => {
    const result = negotiate(manifest(), { ...host, shared: { react: '18.3.0-canary.1' } });
    expect(result.ok).toBe(true);
  });

  it('uses own keys only, so prototype names are just missing', () => {
    const needs = JSON.parse('{"constructor":"1.0","toString":"1.0","__proto__":"1.0"}');
    const shared = JSON.parse(
      '{"constructor":"^1.0.0","__proto__":"^1.0.0","hasOwnProperty":"^1.0.0"}'
    );
    const result = negotiate(manifest({ needs, shared }), host);
    expect(result).toMatchObject({
      ok: false,
      missingModules: ['constructor', 'toString', '__proto__'],
      sharedMismatches: [
        { name: 'constructor', range: '^1.0.0' },
        { name: '__proto__', range: '^1.0.0' },
        { name: 'hasOwnProperty', range: '^1.0.0' },
      ],
    });
  });

  it('never throws, whatever it is given', () => {
    const throwing = Object.defineProperty({}, 'needs', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    const inputs: unknown[] = [
      undefined,
      null,
      'x',
      [],
      {},
      throwing,
      manifest({ needs: { http: 1 } }),
      manifest({ needs: { http: { major: 1 } } }),
      manifest({ shared: { react: 42 } }),
      manifest({ shared: { react: 'not a range' } }),
      manifest({ needs: [] }),
    ];
    const hosts: unknown[] = [
      undefined,
      {},
      { protocol: 'x', modules: { http: 'nope' }, shared: { react: 1 } },
    ];
    for (const input of inputs) {
      for (const candidate of hosts) {
        expect(() => negotiate(input, candidate as HostDescriptor)).not.toThrow();
        expect(negotiate(input, candidate as HostDescriptor).ok).toBe(false);
      }
    }
    expect(negotiate(throwing, host)).toMatchObject({
      ok: false,
      reasons: expect.arrayContaining([
        expect.stringContaining('compatibility could not be checked: boom'),
      ]),
    });
  });
});
