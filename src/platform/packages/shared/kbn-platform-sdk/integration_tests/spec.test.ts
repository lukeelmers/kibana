/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import Fs from 'fs';
import Path from 'path';
import { execFileSync } from 'child_process';
import { validateManifest } from '../src/manifest';
import { HOST_OPERATIONS, PLUGIN_OPERATIONS } from '../src/protocol';
import { compileRouteSchema } from '../src/json_schema';

const SPEC_DIR = Path.resolve(__dirname, '../spec');
const CHECK_SPEC = Path.resolve(__dirname, '../scripts/check_spec.js');

interface CheckResult {
  openapi: Record<string, { valid: boolean; error?: string }>;
  manifests: Record<string, { valid: boolean; errors: unknown[] }>;
  wire: Record<string, { operation: boolean; problems: unknown[] }> & { $operations: string[] };
  validation: Record<string, Record<string, boolean>>;
}

interface ValidationFixture {
  namespace: string;
  schema: Record<string, unknown>;
  cases: Array<{ name: string; value: unknown; valid: boolean }>;
}

const examples = (dir: string) =>
  Fs.readdirSync(Path.join(SPEC_DIR, 'examples', dir)).map((file) => {
    const path = Path.join(SPEC_DIR, 'examples', dir, file);
    return { file, path, manifest: JSON.parse(Fs.readFileSync(path, 'utf8')) };
  });

const all = [...examples('valid'), ...examples('invalid'), ...examples('invalid_semantic')];

// Ajv and swagger-parser compile with `new Function`, which Kibana's Jest setup disallows, so the
// standard tools run in a plain Node process.
const result: CheckResult = JSON.parse(
  execFileSync(process.execPath, [CHECK_SPEC, ...all.map((example) => example.path)], {
    encoding: 'utf8',
  })
);

describe('spec documents, checked with standard tools', () => {
  it.each(['host.openapi.yaml', 'plugin.openapi.yaml'])(
    '%s is a valid OpenAPI 3 document',
    (file) => {
      expect(result.openapi[file]).toEqual({ valid: true });
    }
  );
});

describe('manifest.schema.json (Ajv) and validateManifest agree on every example', () => {
  it.each(examples('valid'))('$file is valid for both', ({ path, manifest }) => {
    expect(result.manifests[path]).toEqual({ valid: true, errors: [] });
    expect(validateManifest(manifest)).toEqual([]);
  });

  it.each(examples('invalid'))('$file is invalid for both', ({ path, manifest }) => {
    expect(result.manifests[path].valid).toBe(false);
    expect(validateManifest(manifest)).not.toEqual([]);
  });

  it.each(examples('invalid_semantic'))(
    '$file passes the schema and fails the cross-field rules',
    ({ path, manifest }) => {
      expect(result.manifests[path].valid).toBe(true);
      expect(validateManifest(manifest)).not.toEqual([]);
    }
  );
});

describe('spec/examples/wire', () => {
  const ids = Fs.readdirSync(Path.join(SPEC_DIR, 'examples', 'wire')).map(
    (file) =>
      JSON.parse(Fs.readFileSync(Path.join(SPEC_DIR, 'examples', 'wire', file), 'utf8'))
        .operationId as string
  );

  it('has an example for every operation of both documents', () => {
    expect(ids.sort()).toEqual(result.wire.$operations);
    const bindings = [...Object.values(HOST_OPERATIONS), ...Object.values(PLUGIN_OPERATIONS)];
    expect(bindings.length).toBe(ids.length);
  });

  it.each(ids)('%s matches the operation schemas', (id) => {
    expect(result.wire[id]).toEqual({ operation: true, problems: [] });
  });
});

describe('spec/examples/validation: Ajv, the fixture and Kibana route validation agree', () => {
  const fixtures = Fs.readdirSync(Path.join(SPEC_DIR, 'examples', 'validation')).map((file) => ({
    name: file.replace(/\.json$/, ''),
    fixture: JSON.parse(
      Fs.readFileSync(Path.join(SPEC_DIR, 'examples', 'validation', file), 'utf8')
    ) as ValidationFixture,
  }));

  it.each(fixtures)('$name', ({ name, fixture }) => {
    const validate = compileRouteSchema(fixture.schema as never, fixture.namespace);
    for (const testCase of fixture.cases) {
      const problem = validate(testCase.value as never);
      expect({ case: testCase.name, ajv: result.validation[name][testCase.name] }).toEqual({
        case: testCase.name,
        ajv: testCase.valid,
      });
      expect({ case: testCase.name, kibana: problem === undefined }).toEqual({
        case: testCase.name,
        kibana: testCase.valid,
      });
      if (problem) expect(problem.startsWith(`[${fixture.namespace}`)).toBe(true);
    }
  });
});
