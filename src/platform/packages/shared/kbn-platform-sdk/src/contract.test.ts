/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import {
  MODULE_CATALOG,
  SDK_EVENT_TYPES,
  SDK_PERMISSIONS,
  createRemoteToken,
  getCatalogEntry,
  ownerOf,
} from './catalog';
import { PlatformSdkError, fromErrorEnvelope, isErrorEnvelope, toErrorEnvelope } from './errors';
import { validateManifest, type PluginManifest } from './manifest';
import { negotiate } from './negotiate';
import { responseFactory } from './modules/http_routes';
import { isLicenseAtLeast, type LicenseSnapshot } from './modules/licensing';
import type { HostDescriptor } from './protocol';
import { assertJsonSerializable, jsonRoundTrip } from './serialization';
import { parseModuleVersion } from './versions';

const host: HostDescriptor = {
  protocol: [1],
  modules: {
    logging: ['1.0'],
    'http.routes': ['1.0'],
    elasticsearch: ['2.0', '1.3'],
    licensing: ['1.0'],
  },
  info: { kibanaVersion: '9.4.0', buildFlavor: 'traditional', dev: false, instanceId: 'i' },
};

const manifest = (needs: Record<string, string>, protocol = 1): PluginManifest =>
  ({ id: 'example', version: '1.0.0', protocol, needs, contributes: {} }) as PluginManifest;

const route = (id: string, path = `/api/example/${id}`) => ({
  id,
  method: 'get',
  path,
  security: { authz: { enabled: false, reason: 'test' } },
});

describe('catalog', () => {
  it('has 21 modules with unique names, 12 implemented, 2 implicit', () => {
    const names = MODULE_CATALOG.map((e) => e.name);
    expect(new Set(names).size).toBe(21);
    expect(MODULE_CATALOG.filter((e) => e.status === 'implemented').map((e) => e.name)).toEqual([
      'logging',
      'config',
      'http.routes',
      'elasticsearch',
      'licensing',
      'identity',
      'savedObjects.types',
      'savedObjects.client',
      'tasks',
      'telemetry',
      'featureFlags',
      'contract',
    ]);
    expect(MODULE_CATALOG.filter((e) => e.implicit).map((e) => e.name)).toEqual([
      'logging',
      'config',
    ]);
  });

  it('uses remotable-shaped tokens and "<major>.<minor>" versions', () => {
    expect(createRemoteToken('core', 'http.routes')).toEqual({
      owner: 'core',
      name: 'http.routes',
      id: 'core.http.routes',
    });
    expect(getCatalogEntry('elasticsearch')?.token.id).toBe('core.elasticsearch');
    for (const entry of MODULE_CATALOG) {
      expect(entry.versions.every((version) => parseModuleVersion(version) !== undefined)).toBe(
        true
      );
    }
  });

  it('owns permissions and event types', () => {
    expect(SDK_PERMISSIONS).toEqual([
      'elasticsearch.internalUser',
      'elasticsearch.security',
      'savedObjects.internalUser',
      'savedObjects.readTypes',
      'savedObjects.writeTypes',
      'tasks.userCredentials',
    ]);
    expect(SDK_EVENT_TYPES).toEqual(['licensing.changed', 'featureFlags.changed']);
    expect(ownerOf('permissions', 'savedObjects.internalUser')).toBe('savedObjects.client');
    expect(ownerOf('eventTypes', 'featureFlags.changed')).toBe('featureFlags');
    expect(ownerOf('permissions', 'elasticsearch.internalUser')).toBe('elasticsearch');
    expect(ownerOf('eventTypes', 'licensing.changed')).toBe('licensing');
  });
});

describe('module versions', () => {
  it.each([
    ['1.0', { major: 1, minor: 0 }],
    ['12.34', { major: 12, minor: 34 }],
    ['0.1', undefined],
    ['1', undefined],
    ['1.01', undefined],
    ['1.0.0', undefined],
    [1, undefined],
  ])('parses %p', (input, expected) => {
    expect(parseModuleVersion(input)).toEqual(expected);
  });
});

describe('negotiate', () => {
  it('accepts a plugin whose needs are all served, and reports the served versions', () => {
    expect(negotiate(manifest({ logging: '1.0', elasticsearch: '1.2' }), host)).toEqual({
      ok: true,
      protocol: 1,
      modules: { logging: '1.0', elasticsearch: '1.3' },
    });
  });

  it('accepts an equal or lower minor of the same major, and serves majors side by side', () => {
    expect(negotiate(manifest({ elasticsearch: '1.3' }), host).ok).toBe(true);
    const result = negotiate(manifest({ elasticsearch: '2.0' }), host);
    expect(result.ok && result.modules).toEqual({ elasticsearch: '2.0' });
  });

  it('refuses a higher minor than served', () => {
    const result = negotiate(manifest({ elasticsearch: '1.4' }), host);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.unsupportedVersions).toEqual([
      { module: 'elasticsearch', needed: '1.4', served: ['2.0', '1.3'] },
    ]);
    expect(result.reasons).toEqual([
      'plugin needs elasticsearch@1.4, host serves elasticsearch@2.0, elasticsearch@1.3',
    ]);
  });

  it('reports missing modules, unsupported versions and protocol mismatch together', () => {
    const result = negotiate(manifest({ tasks: '1.0', licensing: '2.0', logging: '1.0' }, 2), host);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.protocolMismatch).toEqual({ plugin: 2, host: [1] });
    expect(result.missingModules).toEqual(['tasks']);
    expect(result.unsupportedVersions).toEqual([
      { module: 'licensing', needed: '2.0', served: ['1.0'] },
    ]);
  });

  it('does not read needs through the prototype chain', () => {
    const result = negotiate(manifest({ constructor: '1.0', toString: '1.0' }), host);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.missingModules).toEqual(['constructor', 'toString']);
  });
});

describe('validateManifest', () => {
  it('rejects non-objects', () => {
    expect(validateManifest(null)).toEqual(['"manifest" must be an object']);
  });

  it('requires the owning module for each contribution kind, event and permission', () => {
    expect(
      validateManifest({
        ...manifest({}),
        permissions: ['elasticsearch.internalUser'],
        events: ['licensing.changed'],
        contributes: { routes: [route('a')] },
      })
    ).toEqual([
      'R1: "contributes.routes" requires "needs.http.routes"',
      'R1: "events: licensing.changed" requires "needs.licensing"',
      'R1: "permissions: elasticsearch.internalUser" requires "needs.elasticsearch"',
    ]);
  });

  it('rejects duplicate route ids and duplicate method and path', () => {
    expect(
      validateManifest({
        ...manifest({ 'http.routes': '1.0' }),
        contributes: {
          routes: [route('a'), route('a', '/api/example/b'), route('c', '/api/example/b')],
        },
      })
    ).toEqual(['R2: duplicate route id "a"', 'R2: duplicate route "get /api/example/b"']);
  });

  it('rejects integer versions, unknown permissions and unknown events', () => {
    expect(
      validateManifest({
        ...manifest({ elasticsearch: 1 as unknown as string }),
        permissions: ['elasticsearch.superuser'],
        events: ['licensing.removed'],
      })
    ).toEqual([
      '"manifest.needs.elasticsearch" must be a string',
      '"manifest.permissions[0]" must be one of "elasticsearch.internalUser", "elasticsearch.security", "savedObjects.internalUser", "savedObjects.readTypes", "savedObjects.writeTypes", "tasks.userCredentials"',
      '"manifest.events[0]" must be one of "licensing.changed", "featureFlags.changed"',
    ]);
  });

  it('rejects prototype keys as fields', () => {
    expect(
      validateManifest(
        JSON.parse(
          '{"id":"a","version":"1.0.0","protocol":1,"needs":{},"contributes":{},"__proto__":{"x":1}}'
        )
      )
    ).toEqual(['unknown field "manifest.__proto__"']);
  });
});

describe('error envelope', () => {
  it('round trips a PlatformSdkError', () => {
    const envelope = new PlatformSdkError('scope_closed', 'gone', {
      details: { scopeId: 's' },
    }).toEnvelope();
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
    expect(toErrorEnvelope(new Error('boom'), { includeStack: true }).error.stack).toContain(
      'boom'
    );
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
      responseFactory.customError({
        statusCode: 418,
        body: { message: 'tea', attributes: { x: 1 } },
      }),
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
