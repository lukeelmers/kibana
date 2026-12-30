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
import { parse } from 'yaml';

import { HOST_OPERATIONS, PLUGIN_OPERATIONS, type OperationDescriptor } from './protocol';
import { SDK_ERROR_CODES } from './errors';
import { validateManifest } from './manifest';

const SPEC_DIR = Path.resolve(__dirname, '../spec');

interface OpenApiOperation {
  operationId: string;
  security?: unknown[];
}

function readOperations(file: string) {
  const doc = parse(Fs.readFileSync(Path.join(SPEC_DIR, file), 'utf8'));
  const operations: Array<{ operationId: string; method: string; path: string; secured: boolean }> =
    [];
  for (const [path, item] of Object.entries<Record<string, OpenApiOperation>>(doc.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      const security = operation.security ?? doc.security ?? [];
      operations.push({
        operationId: operation.operationId,
        method: method.toUpperCase(),
        path,
        secured: security.length > 0,
      });
    }
  }
  return { doc, operations };
}

function bindingsOf(table: Record<string, OperationDescriptor>) {
  return Object.values(table).map((op) => ({
    operationId: op.operationId,
    method: op.method,
    path: op.path,
    secured: op.auth !== 'none',
  }));
}

const sortById = <T extends { operationId: string }>(list: T[]) =>
  [...list].sort((a, b) => a.operationId.localeCompare(b.operationId));

describe('OpenAPI documents and TypeScript bindings', () => {
  it('every host operation has a matching TS binding, and the other way round', () => {
    const { operations } = readOperations('host.openapi.yaml');
    expect(sortById(operations)).toEqual(sortById(bindingsOf(HOST_OPERATIONS)));
  });

  it('every plugin operation has a matching TS binding, and the other way round', () => {
    const { operations } = readOperations('plugin.openapi.yaml');
    expect(sortById(operations)).toEqual(sortById(bindingsOf(PLUGIN_OPERATIONS)));
  });

  it('both documents list exactly the error codes of the TS binding', () => {
    for (const file of ['host.openapi.yaml', 'plugin.openapi.yaml']) {
      const { doc } = readOperations(file);
      expect(doc.components.schemas.ErrorEnvelope.properties.error.properties.code.enum).toEqual([
        ...SDK_ERROR_CODES,
      ]);
    }
  });
});

describe('manifest.schema.json and validateManifest agree on the examples', () => {
  const examples = (dir: string) =>
    Fs.readdirSync(Path.join(SPEC_DIR, 'examples', dir)).map((file) => {
      const path = Path.join(SPEC_DIR, 'examples', dir, file);
      return { file, path, manifest: JSON.parse(Fs.readFileSync(path, 'utf8')) };
    });
  const all = [...examples('valid'), ...examples('invalid'), ...examples('invalid_semantic')];

  // Ajv compiles schemas with `new Function`, which Kibana's Jest setup disallows, so the schema
  // check runs in a plain Node process.
  const schemaResults: Record<string, { valid: boolean }> = JSON.parse(
    execFileSync(
      process.execPath,
      [Path.resolve(__dirname, '../scripts/validate_manifest_schema.js'), ...all.map((e) => e.path)],
      { encoding: 'utf8' }
    )
  );

  it.each(examples('valid'))('$file is valid for both', ({ path, manifest }) => {
    expect(schemaResults[path]).toEqual({ valid: true, errors: [] });
    expect(validateManifest(manifest)).toEqual([]);
  });

  it.each(examples('invalid'))('$file is invalid for both', ({ path, manifest }) => {
    expect(schemaResults[path].valid).toBe(false);
    expect(validateManifest(manifest)).not.toEqual([]);
  });

  it.each(examples('invalid_semantic'))(
    '$file passes the schema and fails the cross-field rules',
    ({ path, manifest }) => {
      expect(schemaResults[path].valid).toBe(true);
      expect(validateManifest(manifest)).not.toEqual([]);
    }
  );
});
