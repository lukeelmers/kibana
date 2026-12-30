/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { MODULE_CATALOG, createRemoteToken, getCatalogEntry } from './catalog';
import {
  PlatformSdkError,
  fromErrorEnvelope,
  isErrorEnvelope,
  toErrorEnvelope,
} from './errors';
import { validateManifest, type PluginManifest } from './manifest';
import { negotiate } from './negotiate';
import { responseFactory } from './modules/http_routes';
import { isLicenseAtLeast, type LicenseSnapshot } from './modules/licensing';
import type { HostDescriptor } from './protocol';
import { assertJsonSerializable, jsonRoundTrip } from './serialization';

const host: HostDescriptor = {
  protocol: [1],
  modules: { logging: [1], 'http.routes': [1], elasticsearch: [2, 1], licensing: [1] },
  info: { kibanaVersion: '9.4.0', buildFlavor: 'traditional', dev: false },
};

const manifest = (needs: Record<string, number>, protocol = 1): PluginManifest =>
  ({ id: 'example', version: '1.0.0', protocol, needs, contributes: {} } as PluginManifest);

describe('catalog', () => {
  it('has 20 modules with unique names, 6 implemented', () => {
    const names = MODULE_CATALOG.map((e) => e.name);
    expect(new Set(names).size).toBe(20);
    expect(MODULE_CATALOG.filter((e) => e.status === 'implemented').map((e) => e.name)).toEqual([
      'logging',
      'config',
      'http.routes',
      'elasticsearch',
      'licensing',
      'identity',
    ]);
  });

  it('uses remotable-shaped tokens', () => {
    expect(createRemoteToken('core', 'http.routes')).toEqual({
      owner: 'core',
      name: 'http.routes',
      id: 'core.http.routes',
    });
    expect(getCatalogEntry('elasticsearch')?.token.id).toBe('core.elasticsearch');
  });
});

describe('negotiate', () => {
  it('accepts a plugin whose needs are all served', () => {
    expect(negotiate(manifest({ logging: 1, elasticsearch: 1 }), host)).toEqual({
      ok: true,
      protocol: 1,
      modules: { logging: 1, elasticsearch: 1 },
    });
  });

  it('serves a previous major side by side with the current one', () => {
    const result = negotiate(manifest({ elasticsearch: 2 }), host);
    expect(result.ok && result.modules).toEqual({ elasticsearch: 2 });
  });

  it('reports missing modules, unsupported majors and protocol mismatch together', () => {
    const result = negotiate(manifest({ tasks: 1, licensing: 2, logging: 1 }, 2), host);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.protocolMismatch).toEqual({ plugin: 2, host: [1] });
    expect(result.missingModules).toEqual(['tasks']);
    expect(result.unsupportedMajors).toEqual([{ module: 'licensing', needed: 2, served: [1] }]);
    expect(result.reasons).toEqual([
      'plugin speaks protocol 2, host serves 1',
      'host does not serve module "tasks"',
      'plugin needs licensing@2, host serves licensing@1',
    ]);
  });
});

describe('validateManifest', () => {
  it('rejects non-objects', () => {
    expect(validateManifest(null)).toEqual(['manifest must be a JSON object']);
  });

  it('requires the owning module for each contribution kind', () => {
    expect(
      validateManifest({
        ...manifest({}),
        contributes: {
          routes: [
            {
              id: 'a',
              method: 'get',
              path: '/api/a',
              security: { authz: { enabled: false, reason: 'test' } },
            },
          ],
        },
      })
    ).toEqual(['"contributes.routes" requires "needs.http.routes"']);
  });

  it('rejects duplicate method and path', () => {
    const route = { method: 'get', path: '/api/a', security: { authz: { requiredPrivileges: ['x'] } } };
    expect(
      validateManifest({
        ...manifest({ 'http.routes': 1 }),
        contributes: { routes: [{ id: 'a', ...route }, { id: 'b', ...route }] },
      })
    ).toEqual(['duplicate route "get /api/a"']);
  });
});

describe('error envelope', () => {
  it('round trips a PlatformSdkError', () => {
    const envelope = new PlatformSdkError('scope_closed', 'gone', { details: { scopeId: 's' } }).toEnvelope();
    expect(envelope).toEqual({
      error: { code: 'scope_closed', message: 'gone', statusCode: 410, details: { scopeId: 's' } },
    });
    expect(isErrorEnvelope(envelope)).toBe(true);
    const error = fromErrorEnvelope(JSON.parse(JSON.stringify(envelope)));
    expect(error).toBeInstanceOf(PlatformSdkError);
    expect(error.code).toBe('scope_closed');
    expect(error.statusCode).toBe(410);
  });

  it('maps unknown errors to internal_error and only includes stacks on request', () => {
    expect(toErrorEnvelope(new Error('boom')).error).toEqual({
      code: 'internal_error',
      message: 'boom',
      statusCode: 500,
    });
    expect(toErrorEnvelope(new Error('boom'), { includeStack: true }).error.stack).toContain('boom');
  });

  it('maps unknown codes from the wire to internal_error', () => {
    expect(fromErrorEnvelope({ error: { code: 'nope' as any, message: 'x' } }).code).toBe(
      'internal_error'
    );
  });
});

describe('response factory', () => {
  it('builds plain data responses that survive JSON', () => {
    const responses = [
      responseFactory.ok({ body: { a: 1 } }),
      responseFactory.forbidden({ body: 'no' }),
      responseFactory.badRequest(),
      responseFactory.customError({ statusCode: 418, body: { message: 'tea', attributes: { x: 1 } } }),
    ];
    expect(JSON.parse(JSON.stringify(responses))).toEqual([
      { statusCode: 200, body: { a: 1 } },
      { statusCode: 403, body: 'no' },
      { statusCode: 400, body: 'Bad Request' },
      { statusCode: 418, body: { message: 'tea', attributes: { x: 1 } } },
    ]);
  });
});

describe('isLicenseAtLeast', () => {
  const license = (type: LicenseSnapshot['type'], isActive = true): LicenseSnapshot => ({
    isAvailable: true,
    isActive,
    type,
    signature: 's',
  });
  it('compares tiers and requires an active license', () => {
    expect(isLicenseAtLeast(license('gold'), 'basic')).toBe(true);
    expect(isLicenseAtLeast(license('basic'), 'gold')).toBe(false);
    expect(isLicenseAtLeast(license('trial'), 'enterprise')).toBe(true);
    expect(isLicenseAtLeast(license('platinum', false), 'basic')).toBe(false);
    expect(isLicenseAtLeast(undefined, 'basic')).toBe(false);
  });
});

describe('serialization guard', () => {
  it('passes plain JSON data and drops undefined properties', () => {
    expect(jsonRoundTrip({ a: [1, 'x', null, { b: true }], c: undefined }, 'msg')).toEqual({
      a: [1, 'x', null, { b: true }],
    });
  });

  it.each([
    ['a function', { f: () => 1 }, 'msg.f is a function'],
    ['a Date', { d: new Date(0) }, 'msg.d is an instance of Date'],
    ['a Map', { m: new Map() }, 'msg.m is an instance of Map'],
    ['a class instance', { e: new Error('x') }, 'msg.e is an instance of Error'],
    ['NaN', { n: NaN }, 'msg.n is non-finite number NaN'],
    ['a bigint', { n: BigInt(1) }, 'msg.n is a bigint'],
    ['an undefined array item', { a: [undefined] }, 'msg.a[0] is undefined'],
  ])('rejects %s', (_label, value, message) => {
    expect(() => assertJsonSerializable(value, 'msg')).toThrow(message);
  });

  it('rejects cycles', () => {
    const value: Record<string, unknown> = {};
    value.self = value;
    expect(() => assertJsonSerializable(value, 'msg')).toThrow('msg.self is a circular reference');
  });

  it('allows the same object twice when it is not a cycle', () => {
    const shared = { x: 1 };
    expect(() => assertJsonSerializable({ a: shared, b: shared })).not.toThrow();
  });
});
