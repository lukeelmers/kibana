/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import manifestSchemaJson from '../spec/manifest.schema.json';
import { ownerOf } from './catalog';
import type { ContractEventDeclaration, ContractMethodDeclaration } from './modules/contract';
import type { FeatureFlagDeclaration } from './modules/feature_flags';
import type { JsonSchema, RouteDeclaration } from './modules/http_routes';
import type { SavedObjectTypeDeclaration } from './modules/saved_objects';
import type { TaskTypeDeclaration } from './modules/tasks';
import type { TelemetryEventTypeDeclaration } from './modules/telemetry';
import type { ModuleVersion } from './versions';

/**
 * The plugin manifest. Plain JSON data; `spec/manifest.schema.json` is its normative schema.
 * Kibana learns everything it needs at setup from this document and never runs plugin code to
 * discover what a plugin provides.
 */
export interface PluginManifest {
  /** Plugin id, camelCase, unique in the Kibana deployment. */
  id: string;
  /** Version of the plugin build (semver). Independent of the Kibana version. */
  version: string;
  /** Wire protocol version. Always 1 for this SDK. */
  protocol: 1;
  /** Modules the plugin uses, with the version (`"<major>.<minor>"`) it was built against. */
  needs: Record<string, ModuleVersion>;
  /** Elevated capabilities, e.g. `elasticsearch.internalUser`. Each needs its owning module. */
  permissions?: string[];
  /** Host events the plugin subscribes to, e.g. `licensing.changed`. Each needs its owning module. */
  events?: string[];
  /** JSON Schema of the plugin configuration. */
  config?: JsonSchema;
  /** Things the plugin contributes, as data. Each kind is owned by a module the plugin needs. */
  contributes: PluginContributions;
  /**
   * Registry extension contributions, using the field from the Registry Extensions design
   * verbatim. Specified only; not processed by this host.
   */
  extensions?: { contributes: string[] };
}

export interface PluginContributions {
  /** Owned by `http.routes`. */
  routes?: RouteDeclaration[];
  /** Owned by `savedObjects.types`. Registered by the host at setup. */
  savedObjectTypes?: SavedObjectTypeDeclaration[];
  /** Owned by `tasks`. Registered with Task Manager by the host at setup. */
  tasks?: TaskTypeDeclaration[];
  /** Owned by `telemetry`. EBT event types, registered by the host at setup. */
  telemetryEvents?: TelemetryEventTypeDeclaration[];
  /** Owned by `featureFlags`. The flags the plugin reads. */
  featureFlags?: FeatureFlagDeclaration[];
  /** Owned by `contract`. Methods of the plugin's in-process contract served by callback. */
  contractMethods?: ContractMethodDeclaration[];
  /** Owned by `contract`. Events the plugin emits to its Kibana shell. */
  contractEvents?: ContractEventDeclaration[];
}

/**
 * Validates a manifest. Returns a list of human-readable problems, empty when valid.
 *
 * It applies `spec/manifest.schema.json` itself (with the small interpreter below, because Kibana
 * forbids code generation at runtime, which rules out Ajv), then the cross-field rules JSON Schema
 * cannot express. A test checks that Ajv and this function agree on a table of manifests.
 */
export function validateManifest(input: unknown): string[] {
  const problems = checkSchema(manifestSchema, input, 'manifest');
  if (problems.length > 0) {
    return problems;
  }
  return checkCrossFieldRules(input as PluginManifest);
}

function checkCrossFieldRules(manifest: PluginManifest): string[] {
  const problems: string[] = [];
  const requireOwner = (
    kind: 'contributionKinds' | 'eventTypes' | 'permissions',
    value: string,
    where: string
  ) => {
    const owner = ownerOf(kind, value);
    if (owner !== undefined && !Object.hasOwn(manifest.needs, owner)) {
      problems.push(`"${where}" requires "needs.${owner}"`);
    }
  };

  for (const [kind, value] of Object.entries(manifest.contributes)) {
    if (Array.isArray(value) && value.length > 0) {
      requireOwner('contributionKinds', kind, `contributes.${kind}`);
    }
  }
  for (const event of manifest.events ?? []) {
    requireOwner('eventTypes', event, `events: ${event}`);
  }
  for (const permission of manifest.permissions ?? []) {
    requireOwner('permissions', permission, `permissions: ${permission}`);
  }

  const unique = (kind: string, values: string[]) => {
    const seen = new Set<string>();
    for (const value of values) {
      if (seen.has(value)) problems.push(`duplicate ${kind} "${value}"`);
      seen.add(value);
    }
  };
  const contributes = manifest.contributes;
  unique(
    'saved object type',
    (contributes.savedObjectTypes ?? []).map((type) => type.name)
  );
  unique(
    'task type',
    (contributes.tasks ?? []).map((task) => task.type)
  );
  unique(
    'telemetry event type',
    (contributes.telemetryEvents ?? []).map((e) => e.eventType)
  );
  unique(
    'feature flag',
    (contributes.featureFlags ?? []).map((flag) => flag.key)
  );
  unique(
    'contract method',
    (contributes.contractMethods ?? []).map((method) => method.name)
  );
  unique(
    'contract event',
    (contributes.contractEvents ?? []).map((event) => event.name)
  );

  for (const task of contributes.tasks ?? []) {
    if (!task.type.startsWith(`${manifest.id}:`)) {
      problems.push(`task type "${task.type}" must start with "${manifest.id}:"`);
    }
  }
  for (const type of contributes.savedObjectTypes ?? []) {
    const versions = Object.keys(type.modelVersions ?? {})
      .map(Number)
      .sort((a, b) => a - b);
    if (versions.some((version, index) => version !== index + 1)) {
      problems.push(
        `model versions of saved object type "${type.name}" must be consecutive integers from 1`
      );
    }
  }
  for (const flag of contributes.featureFlags ?? []) {
    if (typeof flag.fallback !== flag.type) {
      problems.push(`fallback of feature flag "${flag.key}" must be a ${flag.type}`);
    }
  }

  const ids = new Set<string>();
  const endpoints = new Set<string>();
  for (const route of manifest.contributes.routes ?? []) {
    if (ids.has(route.id)) {
      problems.push(`duplicate route id "${route.id}"`);
    }
    ids.add(route.id);
    const endpoint = `${route.method} ${route.path}`;
    if (endpoints.has(endpoint)) {
      problems.push(`duplicate route "${endpoint}"`);
    }
    endpoints.add(endpoint);
  }
  return problems;
}

/**
 * The subset of JSON Schema 2020-12 that `manifest.schema.json` uses. An unknown keyword throws, so
 * a schema change that needs more fails the tests instead of being ignored.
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
  minItems?: number;
  uniqueItems?: boolean;
  pattern?: string;
  minLength?: number;
  minimum?: number;
  enum?: unknown[];
  const?: unknown;
  oneOf?: SchemaNode[];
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
  'minItems',
  'uniqueItems',
  'pattern',
  'minLength',
  'minimum',
  'enum',
  'const',
  'oneOf',
]);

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
  if (schema.oneOf) {
    const matching = schema.oneOf.filter((option) => checkSchema(option, value, at).length === 0);
    return matching.length === 1 ? [] : [`"${at}" does not match exactly 1 allowed shape`];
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
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        return [`"${at}" must be an integer`];
      }
      return schema.minimum !== undefined && value < schema.minimum
        ? [`"${at}" must be >= ${schema.minimum}`]
        : [];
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
  if (schema.minItems !== undefined && value.length < schema.minItems) {
    problems.push(`"${at}" must have at least ${schema.minItems} items`);
  }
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
  if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) {
    return [`"${at}" must match ${schema.pattern}`];
  }
  return [];
}
