/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { validateManifest, remoteAppManifestJsonSchema } from './manifest';
import { createManifest } from './test_fixtures';

const errorsFor = (input: unknown) => {
  const result = validateManifest(input);
  return result.valid ? [] : result.errors;
};

describe('validateManifest', () => {
  it('accepts a valid manifest and returns it', () => {
    const manifest = createManifest({
      app: {
        id: 'helloRemote',
        title: 'Hello remote',
        euiIconType: 'globe',
        category: 'kibana',
        order: 1000,
        visibleIn: ['globalSearch', 'classicSideNav'],
      },
    });
    expect(validateManifest(manifest)).toEqual({ valid: true, manifest });
  });

  it('allows unknown fields so newer remotes work with older hosts', () => {
    expect(validateManifest({ ...createManifest(), futureField: true }).valid).toBe(true);
  });

  it('rejects non-objects', () => {
    expect(errorsFor(null)).toEqual(['manifest must be a JSON object']);
    expect(errorsFor([])).toEqual(['manifest must be a JSON object']);
  });

  it('reports every invalid top-level field', () => {
    expect(errorsFor({})).toEqual([
      'id must match ^[a-zA-Z][a-zA-Z0-9_-]*$',
      'version must be a valid semver version',
      'title must be a non-empty string',
      'sdk.requires must be an object',
      'shared must be an object',
      'app must be an object',
      'bundle.entry must be a non-empty string',
    ]);
  });

  it('rejects invalid SDK majors and shared ranges', () => {
    const manifest = createManifest({
      sdk: { requires: { http: 1.5, chrome: 0 } },
      shared: { react: 'not a range' },
    });
    expect(errorsFor(manifest)).toEqual([
      'sdk.requires.http must be a positive integer major version',
      'sdk.requires.chrome must be a positive integer major version',
      'shared.react must be a valid semver range',
    ]);
  });

  it('rejects invalid app fields', () => {
    const manifest = {
      ...createManifest(),
      app: { id: '1bad', title: '', category: 'nope', order: '1', visibleIn: ['everywhere'] },
    };
    expect(errorsFor(manifest)).toEqual([
      'app.id must match ^[a-zA-Z][a-zA-Z0-9_-]*$',
      'app.title must be a non-empty string',
      'app.category must be one of kibana, enterpriseSearch, observability, security, management',
      'app.order must be a number',
      'app.visibleIn must only contain globalSearch, classicSideNav, projectSideNav, home, kibanaOverview',
    ]);
  });

  it.each(['/etc/passwd.js', '../outside.js', 'nested/../../outside.js', 'bundle.css'])(
    'rejects bundle entry %s',
    (entry) => {
      expect(errorsFor(createManifest({ bundle: { entry } }))).toEqual([
        'bundle.entry must be a relative path to a .js file inside the bundle directory',
      ]);
    }
  );

  it('keeps the JSON schema in step with the validator', () => {
    expect(remoteAppManifestJsonSchema.required).toEqual(Object.keys(createManifest()));
    const entryPattern = new RegExp(
      remoteAppManifestJsonSchema.properties.bundle.properties.entry.pattern
    );
    expect(entryPattern.test('bundle.js')).toBe(true);
    expect(entryPattern.test('nested/bundle.js')).toBe(true);
    expect(entryPattern.test('../bundle.js')).toBe(false);
    expect(entryPattern.test('/bundle.js')).toBe(false);
  });
});
