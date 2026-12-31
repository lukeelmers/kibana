/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import validRange from 'semver/ranges/valid';
import minVersion from 'semver/ranges/min-version';
import manifestSchemaJson from '../spec/manifest.schema.json';
import type { ModuleVersion } from './versions';

export type AppCategory =
  | 'kibana'
  | 'enterpriseSearch'
  | 'observability'
  | 'security'
  | 'management';
export type AppVisibleIn =
  | 'globalSearch'
  | 'classicSideNav'
  | 'projectSideNav'
  | 'home'
  | 'kibanaOverview';

/**
 * The `manifest.json` a remote app build emits next to its files. Plain JSON data;
 * `spec/manifest.schema.json` is its normative schema.
 */
export interface RemoteAppManifest {
  /** Remote id, camelCase. The bundle must define itself with this id. */
  id: string;
  /** Version of the remote build (semver). */
  version: string;
  /** Entry contract version. Always 1 for this SDK. */
  protocol: 1;
  title: string;
  /** SDK modules the remote uses, with the version (`"<major>.<minor>"`) it was built against. */
  needs: Record<string, ModuleVersion>;
  /** Shared singleton package name to the semver range the remote was tested against. */
  shared: Record<string, string>;
  /** Advanced settings keys the remote reads. */
  uiSettings?: string[];
  contributes: {
    /** Data used to register the Kibana application before any remote code is loaded. */
    app: {
      id: string;
      title: string;
      euiIconType?: string;
      category?: AppCategory;
      order?: number;
      visibleIn?: AppVisibleIn[];
    };
  };
  bundle: {
    /** File name of the entry script. A key of `files`. */
    entry: string;
    /** File name (in the remote's directory) to its sha512 subresource integrity value. */
    files: Record<string, string>;
  };
}

/**
 * Validates a manifest. Returns a list of human-readable problems, empty when valid. Never
 * throws for any input.
 *
 * It applies `spec/manifest.schema.json` itself (with the small interpreter below, because Kibana
 * forbids code generation at runtime, which rules out Ajv), then the cross-field rules JSON Schema
 * cannot express. `integration_tests/spec.test.ts` checks that Ajv and this function agree on
 * every example in `spec/examples/`. This is the same approach as the server platform SDK.
 */
export function validateManifest(input: unknown): string[] {
  try {
    const problems = checkSchema(manifestSchema, input, 'manifest');
    if (problems.length > 0) {
      return problems;
    }
    return checkCrossFieldRules(input as RemoteAppManifest);
  } catch (error) {
    // e.g. a cyclic object or a throwing getter passed from JavaScript; JSON input cannot do this
    return [`manifest could not be checked: ${error instanceof Error ? error.message : error}`];
  }
}

/** Type guard form of {@link validateManifest}. */
export function isValidManifest(input: unknown): input is RemoteAppManifest {
  return validateManifest(input).length === 0;
}

function checkCrossFieldRules(manifest: RemoteAppManifest): string[] {
  const problems: string[] = [];
  const { entry, files } = manifest.bundle;
  if (!Object.hasOwn(files, entry)) {
    problems.push(`"manifest.bundle.entry" must be a key of "manifest.bundle.files"`);
  }
  if (!entry.endsWith('.js')) {
    problems.push(`"manifest.bundle.entry" must be a .js file`);
  }
  for (const [name, range] of Object.entries(manifest.shared)) {
    let lowerBound: string | undefined;
    try {
      lowerBound = validRange(range) === null ? undefined : minVersion(range)?.version;
    } catch {
      lowerBound = undefined;
    }
    if (lowerBound === undefined) {
      problems.push(`"manifest.shared.${name}" must be a valid semver range`);
    } else if (lowerBound === '0.0.0') {
      problems.push(`"manifest.shared.${name}" must have a lower bound (0.0.0 satisfies it)`);
    }
  }
  return problems;
}

/**
 * The subset of JSON Schema 2020-12 that `manifest.schema.json` uses. An unknown keyword throws,
 * so a schema change that needs more fails the tests instead of being ignored.
 */
interface SchemaNode {
  $ref?: string;
  type?: 'object' | 'array' | 'string' | 'integer' | 'number' | 'boolean';
  properties?: Record<string, SchemaNode>;
  required?: string[];
  additionalProperties?: boolean | SchemaNode;
  propertyNames?: SchemaNode;
  minProperties?: number;
  items?: SchemaNode;
  uniqueItems?: boolean;
  pattern?: string;
  minLength?: number;
  enum?: unknown[];
  const?: unknown;
}

const manifestSchema = manifestSchemaJson as unknown as SchemaNode & {
  $defs: Record<string, SchemaNode>;
};

const ANNOTATIONS = new Set(['$schema', '$id', '$defs', 'title', 'description']);
const KEYWORDS = new Set([
  '$ref',
  'type',
  'properties',
  'required',
  'additionalProperties',
  'propertyNames',
  'minProperties',
  'items',
  'uniqueItems',
  'pattern',
  'minLength',
  'enum',
  'const',
]);

const patterns = new Map<string, RegExp>();
const toRegExp = (pattern: string) => {
  let regExp = patterns.get(pattern);
  if (!regExp) {
    regExp = new RegExp(pattern, 'u');
    patterns.set(pattern, regExp);
  }
  return regExp;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveRef(ref: string): SchemaNode {
  const prefix = '#/$defs/';
  const defs = manifestSchema.$defs;
  const name = ref.slice(prefix.length);
  if (!ref.startsWith(prefix) || !Object.hasOwn(defs, name)) {
    throw new Error(`manifest schema: unsupported $ref ${ref}`);
  }
  return defs[name];
}

function checkSchema(schema: SchemaNode, value: unknown, at: string): string[] {
  for (const keyword of Object.keys(schema)) {
    if (!KEYWORDS.has(keyword) && !ANNOTATIONS.has(keyword)) {
      throw new Error(`manifest schema: unsupported keyword "${keyword}" at ${at}`);
    }
  }
  if (schema.$ref) {
    return checkSchema(resolveRef(schema.$ref), value, at);
  }
  if (schema.const !== undefined && value !== schema.const) {
    return [`"${at}" must be ${JSON.stringify(schema.const)}`];
  }
  if (schema.enum && !schema.enum.includes(value)) {
    return [`"${at}" must be one of ${schema.enum.map((v) => JSON.stringify(v)).join(', ')}`];
  }

  switch (schema.type) {
    case 'object':
      return isRecord(value) ? checkObject(schema, value, at) : [`"${at}" must be an object`];
    case 'array':
      return Array.isArray(value) ? checkArray(schema, value, at) : [`"${at}" must be an array`];
    case 'string':
      return typeof value === 'string'
        ? checkString(schema, value, at)
        : [`"${at}" must be a string`];
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
        ? []
        : [`"${at}" must be an integer`];
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
        ? []
        : [`"${at}" must be a number`];
    case 'boolean':
      return typeof value === 'boolean' ? [] : [`"${at}" must be a boolean`];
    default:
      // No `type`: like JSON Schema, keywords apply to the values they are about.
      if (typeof value === 'string') return checkString(schema, value, at);
      if (Array.isArray(value)) return checkArray(schema, value, at);
      if (isRecord(value)) return checkObject(schema, value, at);
      return [];
  }
}

function checkObject(schema: SchemaNode, value: Record<string, unknown>, at: string): string[] {
  const problems: string[] = [];
  const keys = Object.keys(value);
  for (const name of schema.required ?? []) {
    if (!Object.hasOwn(value, name)) {
      problems.push(`"${at}.${name}" is required`);
    }
  }
  if (schema.minProperties !== undefined && keys.length < schema.minProperties) {
    problems.push(`"${at}" must have at least ${schema.minProperties} properties`);
  }
  for (const key of keys) {
    const child = `${at}.${key}`;
    if (schema.propertyNames) {
      problems.push(...checkSchema(schema.propertyNames, key, `${child} (name)`));
    }
    if (schema.properties && Object.hasOwn(schema.properties, key)) {
      problems.push(...checkSchema(schema.properties[key], value[key], child));
    } else if (schema.additionalProperties === false) {
      problems.push(`unknown field "${child}"`);
    } else if (isRecord(schema.additionalProperties)) {
      problems.push(...checkSchema(schema.additionalProperties, value[key], child));
    }
  }
  return problems;
}

function checkArray(schema: SchemaNode, value: unknown[], at: string): string[] {
  const problems: string[] = [];
  if (
    schema.uniqueItems &&
    new Set(value.map((item) => JSON.stringify(item))).size !== value.length
  ) {
    problems.push(`"${at}" must not contain duplicates`);
  }
  if (schema.items) {
    value.forEach((item, index) =>
      problems.push(...checkSchema(schema.items!, item, `${at}[${index}]`))
    );
  }
  return problems;
}

function checkString(schema: SchemaNode, value: string, at: string): string[] {
  if (schema.minLength !== undefined && value.length < schema.minLength) {
    return [`"${at}" must not be empty`];
  }
  if (schema.pattern !== undefined && !toRegExp(schema.pattern).test(value)) {
    return [`"${at}" must match ${schema.pattern}`];
  }
  return [];
}
