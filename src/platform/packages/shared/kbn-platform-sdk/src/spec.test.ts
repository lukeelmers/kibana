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
import { parse } from 'yaml';

import {
  HOST_OPERATIONS,
  PLUGIN_OPERATIONS,
  SDK_HEADERS,
  type OperationDescriptor,
} from './protocol';
import { SDK_ERROR_CODES, SDK_ERROR_STATUS } from './errors';
import { validateManifest } from './manifest';
import { SDK_EVENT_TYPES, SDK_PERMISSIONS } from './catalog';
import manifestSchema from '../spec/manifest.schema.json';

const SPEC_DIR = Path.resolve(__dirname, '../spec');

interface OpenApiOperation {
  operationId: string;
  security?: Array<Record<string, unknown>>;
  'x-kbn-scope'?: string;
}

const readDoc = (file: string) => parse(Fs.readFileSync(Path.join(SPEC_DIR, file), 'utf8'));

/** Maps an OpenAPI security requirement to the binding's `auth`. */
function authOf(security: Array<Record<string, unknown>>) {
  if (security.length === 0) return 'none';
  const schemes = Object.keys(security[0]).sort().join('+');
  if (security.length === 1 && schemes === 'pluginSecret') return 'secret';
  if (security.length === 1 && schemes === 'pluginSecret+scopeToken') return 'secret_and_scope';
  return `unsupported: ${JSON.stringify(security)}`;
}

function readOperations(file: string) {
  const doc = readDoc(file);
  const operations = [];
  for (const [path, item] of Object.entries<Record<string, OpenApiOperation>>(doc.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      operations.push({
        operationId: operation.operationId,
        method: method.toUpperCase(),
        path,
        auth: authOf(operation.security ?? doc.security ?? []),
        scope: operation['x-kbn-scope'],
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
    auth: op.auth,
    scope: op.scope,
  }));
}

const sortById = <T extends { operationId: string }>(list: T[]) =>
  [...list].sort((a, b) => a.operationId.localeCompare(b.operationId));

describe('OpenAPI documents and TypeScript bindings', () => {
  const host = readOperations('host.openapi.yaml');
  const plugin = readOperations('plugin.openapi.yaml');

  it('every host operation has a matching TS binding (method, path, auth, scope), and back', () => {
    expect(sortById(host.operations)).toEqual(sortById(bindingsOf(HOST_OPERATIONS)));
  });

  it('every plugin operation has a matching TS binding (method, path, auth, scope), and back', () => {
    expect(sortById(plugin.operations)).toEqual(sortById(bindingsOf(PLUGIN_OPERATIONS)));
  });

  it('documents the scope header the bindings use', () => {
    expect(host.doc.components.securitySchemes.scopeToken).toMatchObject({
      type: 'apiKey',
      in: 'header',
      name: SDK_HEADERS.scope,
    });
  });

  it('both documents list exactly the error codes of the TS binding, with their statuses', () => {
    for (const { doc } of [host, plugin]) {
      expect(doc.components.schemas.ErrorEnvelope.properties.error.properties.code.enum).toEqual([
        ...SDK_ERROR_CODES,
      ]);
    }
    for (const code of SDK_ERROR_CODES) {
      expect(host.doc.info.description).toContain(`| ${code} | ${SDK_ERROR_STATUS[code]}`);
    }
  });

  it('schemas defined in both documents are identical', () => {
    const hostSchemas = host.doc.components.schemas;
    const pluginSchemas = plugin.doc.components.schemas;
    const shared = Object.keys(hostSchemas).filter((name) => name in pluginSchemas);
    expect(shared).toEqual(
      expect.arrayContaining([
        'ErrorEnvelope',
        'ScopeEnvelope',
        'HostDescriptor',
        'LicenseSnapshot',
      ])
    );
    for (const name of shared) {
      expect({ name, schema: pluginSchemas[name] }).toEqual({ name, schema: hostSchemas[name] });
    }
  });

  it('the event and permission enums of the manifest schema come from the catalog', () => {
    expect(manifestSchema.properties.permissions.items.enum).toEqual([...SDK_PERMISSIONS]);
    expect(manifestSchema.properties.events.items.enum).toEqual([...SDK_EVENT_TYPES]);
  });
});

describe('validateManifest on the spec examples', () => {
  // The JSON Schema side of the comparison (Ajv) runs in integration_tests/spec.test.ts.
  const examples = (dir: string) =>
    Fs.readdirSync(Path.join(SPEC_DIR, 'examples', dir)).map((file) => ({
      file,
      manifest: JSON.parse(Fs.readFileSync(Path.join(SPEC_DIR, 'examples', dir, file), 'utf8')),
    }));

  it.each(examples('valid'))('$file is valid', ({ manifest }) => {
    expect(validateManifest(manifest)).toEqual([]);
  });

  it.each([...examples('invalid'), ...examples('invalid_semantic')])(
    '$file is invalid',
    ({ manifest }) => {
      expect(validateManifest(manifest)).not.toEqual([]);
    }
  );
});
