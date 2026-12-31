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
import { declaresFeature, undeclaredFeatureMessage } from './features';
import { checkRouteSchema, compileEbtSchema } from './json_schema';
import type { ContractEventDeclaration, ContractMethodDeclaration } from './modules/contract';
import type { FeatureFlagDeclaration } from './modules/feature_flags';
import type { JsonSchema, RouteDeclaration } from './modules/http_routes';
import {
  SAVED_OBJECT_FIELD_PARAMETERS,
  SAVED_OBJECT_FIELD_TYPES,
  SAVED_OBJECT_MAPPING_LIMITS,
  type SavedObjectTypeAccess,
  type SavedObjectTypeDeclaration,
} from './modules/saved_objects';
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
  /**
   * Wire protocol version. 1 for this SDK. The schema accepts any positive integer so that a host
   * can answer a manifest for a newer protocol with `incompatible` (naming both versions) instead
   * of a schema error.
   */
  protocol: number;
  /** Modules the plugin uses, with the version (`"<major>.<minor>"`) it was built against. */
  needs: Record<string, ModuleVersion>;
  /** Elevated capabilities, e.g. `elasticsearch.internalUser`. Each needs its owning module. */
  permissions?: string[];
  /** Host events the plugin subscribes to, e.g. `licensing.changed`. Each needs its owning module. */
  events?: string[];
  /** savedObjects.client 1.1: other owners' saved object types the plugin uses as the current user. */
  savedObjectTypeAccess?: SavedObjectTypeAccess;
  /** JSON Schema of the plugin configuration. */
  config?: JsonSchema;
  /** Things the plugin contributes, as data. Each kind is owned by a module the plugin needs. */
  contributes: PluginContributions;
  /**
   * Registry extension contributions, using the field from the Registry Extensions design
   * verbatim. Specified only; not processed by this host.
   */
  extensions?: { contributes: string[] };
  /** Extension data (`x-` prefix) for tools. Ignored by the host; part of the manifest hash. */
  [extension: `x-${string}`]: unknown;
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

/** Longest task timeout a manifest may declare. Hosts may cap runs lower (`maxScopeLifetime`). */
export const MAX_TASK_TIMEOUT_MS = 60 * 60 * 1000;

/**
 * The cross-field rules, numbered as in the README ("Manifest rules"). Each problem names its rule.
 */
function checkCrossFieldRules(manifest: PluginManifest): string[] {
  const problems: string[] = [];
  const requireOwner = (
    kind: 'contributionKinds' | 'eventTypes' | 'permissions',
    value: string,
    where: string
  ) => {
    const owner = ownerOf(kind, value);
    if (owner !== undefined && !Object.hasOwn(manifest.needs, owner)) {
      problems.push(`R1: "${where}" requires "needs.${owner}"`);
    }
  };

  // R1: every contribution kind, event type and permission needs its owning module.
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

  // R2: names are unique within their kind.
  const unique = (kind: string, values: string[]) => {
    const seen = new Set<string>();
    for (const value of values) {
      if (seen.has(value)) problems.push(`R2: duplicate ${kind} "${value}"`);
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
  const ids = new Set<string>();
  const endpoints = new Set<string>();
  for (const route of manifest.contributes.routes ?? []) {
    if (ids.has(route.id)) {
      problems.push(`R2: duplicate route id "${route.id}"`);
    }
    ids.add(route.id);
    const endpoint = `${route.method} ${route.path}`;
    if (endpoints.has(endpoint)) {
      problems.push(`R2: duplicate route "${endpoint}"`);
    }
    endpoints.add(endpoint);
  }

  // R3: task types start with "<id>:"; timeouts are at most 1 hour.
  for (const task of contributes.tasks ?? []) {
    if (!task.type.startsWith(`${manifest.id}:`)) {
      problems.push(`R3: task type "${task.type}" must start with "${manifest.id}:"`);
    }
    if (task.timeout !== undefined && durationToMs(task.timeout) > MAX_TASK_TIMEOUT_MS) {
      problems.push(`R3: timeout of task type "${task.type}" must be at most 1h`);
    }
  }

  // R4: saved object types: consecutive model versions, mapping limits, additions are mapped.
  for (const type of contributes.savedObjectTypes ?? []) {
    problems.push(...checkSavedObjectType(type).map((problem) => `R4: ${problem}`));
  }

  // R5: a feature flag fallback has the flag's type.
  for (const flag of contributes.featureFlags ?? []) {
    if (typeof flag.fallback !== flag.type) {
      problems.push(`R5: fallback of feature flag "${flag.key}" must be a ${flag.type}`);
    }
  }

  // R6: EBT schemas are in the analytics client's format.
  for (const event of contributes.telemetryEvents ?? []) {
    try {
      compileEbtSchema(event.schema);
    } catch (error) {
      problems.push(`R6: schema of telemetry event type "${event.eventType}": ${error.message}`);
    }
  }

  // R7: a feature added by a module minor needs that minor in needs.
  const requireFeature = (feature: Parameters<typeof declaresFeature>[1], where: string) => {
    if (!declaresFeature(manifest.needs, feature)) {
      problems.push(`R7: ${where}: ${undeclaredFeatureMessage(manifest.needs, feature)}`);
    }
  };
  for (const route of contributes.routes ?? []) {
    if (route.hostValidation) {
      requireFeature('routeHostValidation', `route "${route.id}"`);
      // R8: host-validated route schemas use only the supported keywords.
      for (const part of ['params', 'query', 'body'] as const) {
        const schema = route.schemas?.[part];
        if (schema === undefined) continue;
        try {
          checkRouteSchema(schema);
        } catch (error) {
          problems.push(`R8: route "${route.id}" schemas.${part}: ${error.message}`);
        }
      }
    }
  }
  const permissions = manifest.permissions ?? [];
  if (permissions.includes('elasticsearch.security')) {
    requireFeature('esSecurityPermission', 'permissions');
  }

  // R9: savedObjectTypeAccess and its permissions go together.
  const access = manifest.savedObjectTypeAccess;
  const declaresAccess = (access?.read?.length ?? 0) > 0 || (access?.write?.length ?? 0) > 0;
  if (
    declaresAccess ||
    permissions.some((p) => p.startsWith('savedObjects.') && p.endsWith('Types'))
  ) {
    requireFeature('savedObjectTypeAccess', 'savedObjectTypeAccess');
  }
  for (const [list, permission] of [
    ['read', 'savedObjects.readTypes'],
    ['write', 'savedObjects.writeTypes'],
  ] as const) {
    const listed = (access?.[list]?.length ?? 0) > 0;
    if (listed !== permissions.includes(permission)) {
      problems.push(
        `R9: savedObjectTypeAccess.${list} and the "${permission}" permission must be declared together`
      );
    }
  }
  const own = new Set((contributes.savedObjectTypes ?? []).map((type) => type.name));
  for (const name of [...(access?.read ?? []), ...(access?.write ?? [])]) {
    if (own.has(name)) {
      problems.push(`R9: savedObjectTypeAccess lists the plugin's own type "${name}"`);
    }
  }
  return problems;
}

/**
 * The canonical JSON text of a manifest (or any JSON value), per RFC 8785, the JSON
 * Canonicalization Scheme (JCS): object keys sorted by their UTF-16 code units, no whitespace,
 * strings escaped as ECMAScript `JSON.stringify` does, and numbers in ECMAScript's shortest
 * round-trip form (`1e+30`, `4.5`, `0.002`, `-0` as `0`). JCS is defined in terms of ECMAScript, so
 * here it is `JSON.stringify` with sorted keys. Inputs must be I-JSON (no lone surrogates).
 * The manifest hash is the SHA-256 of its UTF-8 bytes, written `sha256:<hex>` (see
 * `spec/plugin.openapi.yaml`, "Manifest identity"; test vectors in
 * `spec/examples/canonical_json/vectors.json`). Key order and whitespace of the file therefore
 * never change the hash.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(',')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.keys(value)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .sort()
      .map(
        (key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`
      );
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * Rolling upgrade rule for saved object types (R10, core's 2-step rule): an attribute that model
 * version N requires (in its `schemas.attributes.required`) must already be known to model version
 * N-1, that is, listed in N-1's `schemas.attributes.properties` (optional there is enough). Nodes
 * still on the release with N-1 drop attributes their schema does not know on partial updates, so
 * a document written by N would lose a required attribute. The legal sequence is 2 releases: N-1
 * adds the attribute as optional, N makes it required. Model version 1 has no predecessor.
 * Returned separately from `validateManifest`: the host refuses these for manifests it does not
 * ship itself (remotes and `manifestPath` releases) and warns for manifests bundled with Kibana.
 */
export function checkRollingUpgradeRules(manifest: PluginManifest): string[] {
  const problems: string[] = [];
  for (const type of manifest.contributes?.savedObjectTypes ?? []) {
    const versions = type.modelVersions ?? {};
    for (const [version, modelVersion] of Object.entries(versions)) {
      const previous = versions[String(Number(version) - 1)];
      const required = modelVersion.schemas?.attributes?.required ?? [];
      if (!previous || required.length === 0) continue;
      const known = new Set(Object.keys(previous.schemas?.attributes?.properties ?? {}));
      const unknown = required.filter((name) => !known.has(name));
      if (unknown.length > 0) {
        const names = unknown.map((name) => `"${name}"`).join(', ');
        problems.push(
          `R10: saved object type "${type.name}" model version ${version} requires ${names}, ` +
            `which model version ${Number(version) - 1} does not declare in ` +
            `schemas.attributes.properties; declare it as optional in 1 model version and ` +
            `require it in the next (nodes on the previous release drop attributes their schema ` +
            `does not know on partial updates)`
        );
      }
    }
  }
  return problems;
}

/** `"10m"` to milliseconds (`<n>s`, `<n>m`, `<n>h`, as the schema allows). */
export function durationToMs(value: string) {
  const match = /^([1-9][0-9]*)([smh])$/.exec(value);
  if (!match) return NaN;
  const unit = { s: 1000, m: 60_000, h: 3_600_000 }[match[2] as 's' | 'm' | 'h'];
  return Number(match[1]) * unit;
}

function checkSavedObjectType(type: SavedObjectTypeDeclaration): string[] {
  const problems: string[] = [];
  const versions = Object.keys(type.modelVersions ?? {})
    .map(Number)
    .sort((a, b) => a - b);
  if (versions.some((version, index) => version !== index + 1)) {
    problems.push(
      `model versions of saved object type "${type.name}" must be consecutive integers from 1`
    );
  }
  let fields = 0;
  const walk = (properties: unknown, at: string, depth: number) => {
    if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) {
      problems.push(`"${type.name}" ${at || 'mappings'}.properties must be an object`);
      return;
    }
    if (depth > SAVED_OBJECT_MAPPING_LIMITS.maxDepth) {
      problems.push(
        `"${type.name}" mappings nest deeper than ${SAVED_OBJECT_MAPPING_LIMITS.maxDepth} levels at ${at}`
      );
      return;
    }
    for (const [name, field] of Object.entries(properties as Record<string, unknown>)) {
      const path = at ? `${at}.${name}` : name;
      fields++;
      problems.push(...checkField(type.name, path, field));
      const f = field as Record<string, unknown>;
      if (f?.properties !== undefined) walk(f.properties, path, depth + 1);
      if (f?.fields !== undefined && typeof f.fields === 'object' && f.fields !== null) {
        for (const [sub, subField] of Object.entries(f.fields)) {
          fields++;
          problems.push(...checkField(type.name, `${path}.${sub}`, subField, true));
        }
      }
    }
  };
  walk(type.mappings.properties, '', 1);
  if (fields > SAVED_OBJECT_MAPPING_LIMITS.maxFields) {
    problems.push(
      `"${type.name}" maps ${fields} fields; at most ${SAVED_OBJECT_MAPPING_LIMITS.maxFields} are allowed`
    );
  }
  for (const [version, modelVersion] of Object.entries(type.modelVersions ?? {})) {
    for (const change of modelVersion.changes) {
      if (change.type !== 'mappings_addition') continue;
      for (const path of leafPaths(change.addedMappings)) {
        if (!hasPath(type.mappings.properties, path)) {
          problems.push(
            `"${type.name}" model version ${version} adds mapping "${path}", which is not in mappings`
          );
        }
      }
    }
  }
  return problems;
}

function checkField(typeName: string, path: string, field: unknown, multiField = false): string[] {
  if (typeof field !== 'object' || field === null || Array.isArray(field)) {
    return [`"${typeName}" field "${path}" must be an object`];
  }
  const problems: string[] = [];
  const f = field as Record<string, unknown>;
  for (const key of Object.keys(f)) {
    if (!(SAVED_OBJECT_FIELD_PARAMETERS as readonly string[]).includes(key)) {
      problems.push(
        `"${typeName}" field "${path}" uses mapping parameter "${key}", which is not allowed`
      );
    }
  }
  const fieldType = f.type ?? (f.properties !== undefined ? 'object' : undefined);
  if (!(SAVED_OBJECT_FIELD_TYPES as readonly string[]).includes(fieldType as string)) {
    problems.push(
      `"${typeName}" field "${path}" has type "${String(fieldType)}", which is not allowed`
    );
  }
  if (
    f.dynamic !== undefined &&
    f.dynamic !== false &&
    f.dynamic !== 'false' &&
    f.dynamic !== 'strict'
  ) {
    problems.push(`"${typeName}" field "${path}" must not be dynamic`);
  }
  if (multiField && (f.properties !== undefined || f.fields !== undefined)) {
    problems.push(`"${typeName}" multi-field "${path}" cannot have properties or fields`);
  }
  return problems;
}

/** Dotted paths of the fields an `addedMappings` object declares (objects and their children). */
function leafPaths(mappings: unknown, at = ''): string[] {
  if (typeof mappings !== 'object' || mappings === null) return [];
  const paths: string[] = [];
  for (const [name, field] of Object.entries(mappings as Record<string, unknown>)) {
    const path = at ? `${at}.${name}` : name;
    paths.push(path);
    const nested = (field as Record<string, unknown>)?.properties;
    if (nested !== undefined) paths.push(...leafPaths(nested, path));
  }
  return paths;
}

function hasPath(properties: unknown, path: string): boolean {
  let current: unknown = properties;
  const parts = path.split('.');
  for (let i = 0; i < parts.length; i++) {
    if (typeof current !== 'object' || current === null || !Object.hasOwn(current, parts[i])) {
      return false;
    }
    const field = (current as Record<string, Record<string, unknown>>)[parts[i]];
    current = i < parts.length - 1 ? field?.properties : field;
  }
  return true;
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
  maxLength?: number;
  minimum?: number;
  patternProperties?: Record<string, SchemaNode>;
  enum?: unknown[];
  const?: unknown;
  oneOf?: SchemaNode[];
}

const manifestSchema = manifestSchemaJson as unknown as SchemaNode & {
  $defs: Record<string, SchemaNode>;
};

const ANNOTATIONS = new Set(['$schema', '$id', '$defs', 'title', 'description']);
/** String lengths count Unicode code points, as JSON Schema does (not UTF-16 code units). */
export function codePointLength(value: string) {
  return Array.from(value).length;
}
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
  'maxLength',
  'minimum',
  'patternProperties',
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
    const pattern = Object.keys(schema.patternProperties ?? {}).find((p) =>
      new RegExp(p, 'u').test(key)
    );
    if (schema.properties && Object.hasOwn(schema.properties, key)) {
      problems.push(...checkSchema(schema.properties[key], value[key], child));
    } else if (pattern !== undefined) {
      problems.push(...checkSchema(schema.patternProperties![pattern], value[key], child));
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
  const length = codePointLength(value);
  if (schema.minLength !== undefined && length < schema.minLength) {
    return [`"${at}" must not be empty`];
  }
  if (schema.maxLength !== undefined && length > schema.maxLength) {
    return [`"${at}" must be at most ${schema.maxLength} characters`];
  }
  if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) {
    return [`"${at}" must match ${schema.pattern}`];
  }
  return [];
}
