/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * Small interpreters for the 2 kinds of data schemas a manifest carries, so Kibana can enforce
 * them without code generation (Kibana runs with code generation from strings disabled, which
 * rules out Ajv at runtime):
 * - route schemas (`schemas.params`, `schemas.query`, `schemas.body` of a route with
 *   `hostValidation: true`): a JSON Schema 2020-12 subset, `ROUTE_SCHEMA_KEYWORDS`;
 * - EBT event schemas (`telemetryEvents[].schema`): the format of Kibana's analytics client.
 * Both throw at compile time on anything they do not understand, so a schema is never half
 * enforced.
 */

type Json = unknown;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// ---------------------------------------------------------------------------------------------
// Route schemas
// ---------------------------------------------------------------------------------------------

/** Keywords route schemas may use. Annotations are accepted and ignored (`default` is not applied). */
export const ROUTE_SCHEMA_KEYWORDS = [
  'type',
  'properties',
  'required',
  'additionalProperties',
  'propertyNames',
  'items',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minLength',
  'maxLength',
  'pattern',
  'enum',
  'const',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'oneOf',
  'anyOf',
] as const;

const ROUTE_SCHEMA_ANNOTATIONS = [
  'title',
  'description',
  'default',
  'examples',
  '$comment',
  'deprecated',
];

const JSON_TYPES = ['object', 'array', 'string', 'integer', 'number', 'boolean', 'null'];

export type RouteValidator = (value: Json) => string | undefined;

/**
 * Compiles a route schema. The returned function gives `undefined` for a valid value, otherwise
 * the first problem as `[<path>]: <reason>` where `<path>` starts with `namespace` (e.g.
 * `request body.pattern`). The wording is not part of the contract; status and shape are.
 * Throws when the schema uses a keyword outside `ROUTE_SCHEMA_KEYWORDS`.
 */
export function compileRouteSchema(schema: Json, namespace: string): RouteValidator {
  checkRouteSchema(schema, '#');
  return (value) => validateRouteValue(schema as RouteSchema, value, namespace);
}

interface RouteSchema {
  type?: string | string[];
  properties?: Record<string, RouteSchema>;
  required?: string[];
  additionalProperties?: boolean | RouteSchema;
  propertyNames?: RouteSchema;
  items?: RouteSchema;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  enum?: Json[];
  const?: Json;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  oneOf?: RouteSchema[];
  anyOf?: RouteSchema[];
}

/** Throws on the first unsupported keyword or malformed keyword value. */
export function checkRouteSchema(schema: Json, at = '#'): void {
  if (!isRecord(schema)) throw new Error(`route schema ${at} must be an object`);
  for (const [keyword, value] of Object.entries(schema)) {
    if (ROUTE_SCHEMA_ANNOTATIONS.includes(keyword)) continue;
    if (!(ROUTE_SCHEMA_KEYWORDS as readonly string[]).includes(keyword)) {
      throw new Error(`route schema ${at} uses unsupported keyword "${keyword}"`);
    }
    const fail = (expected: string) => {
      throw new Error(`route schema ${at}/${keyword} must be ${expected}`);
    };
    switch (keyword) {
      case 'type': {
        const types = Array.isArray(value) ? value : [value];
        if (types.length === 0 || !types.every((t) => JSON_TYPES.includes(t as string))) {
          fail(`one of ${JSON_TYPES.join(', ')} or an array of them`);
        }
        break;
      }
      case 'properties':
        if (!isRecord(value)) fail('an object');
        for (const [name, child] of Object.entries(value as object)) {
          checkRouteSchema(child, `${at}/properties/${name}`);
        }
        break;
      case 'additionalProperties':
        if (typeof value !== 'boolean') checkRouteSchema(value, `${at}/additionalProperties`);
        break;
      case 'propertyNames':
      case 'items':
        checkRouteSchema(value, `${at}/${keyword}`);
        break;
      case 'oneOf':
      case 'anyOf':
        if (!Array.isArray(value) || value.length === 0) fail('a non-empty array');
        (value as Json[]).forEach((child, i) => checkRouteSchema(child, `${at}/${keyword}/${i}`));
        break;
      case 'required':
        if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
          fail('an array of strings');
        }
        break;
      case 'enum':
        if (!Array.isArray(value)) fail('an array');
        break;
      case 'pattern':
        if (typeof value !== 'string') fail('a string');
        try {
          new RegExp(value as string, 'u');
        } catch {
          fail('a valid regular expression');
        }
        break;
      case 'uniqueItems':
        if (typeof value !== 'boolean') fail('a boolean');
        break;
      case 'const':
        break;
      default:
        if (typeof value !== 'number' || !Number.isFinite(value)) fail('a number');
    }
  }
}

function typeOf(value: Json): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function matchesType(type: string, value: Json) {
  const actual = typeOf(value);
  return type === actual || (type === 'number' && actual === 'integer');
}

/** Length in Unicode code points, as JSON Schema counts. */
const codePoints = (text: string) => [...text].length;

const formatPath = (path: string) => `[${path}]`;

function validateRouteValue(schema: RouteSchema, value: Json, path: string): string | undefined {
  const problem = (reason: string) => `${formatPath(path)}: ${reason}`;

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => matchesType(type, value))) {
      return problem(`expected value of type [${types.join('|')}] but got [${typeOf(value)}]`);
    }
  }
  if (schema.const !== undefined && JSON.stringify(schema.const) !== JSON.stringify(value)) {
    return problem(`expected value to equal [${JSON.stringify(schema.const)}]`);
  }
  if (schema.enum && !schema.enum.some((v) => JSON.stringify(v) === JSON.stringify(value))) {
    return problem(`expected one of [${schema.enum.map((v) => JSON.stringify(v)).join(', ')}]`);
  }
  for (const keyword of ['oneOf', 'anyOf'] as const) {
    const options = schema[keyword];
    if (options) {
      const matching = options.filter((o) => validateRouteValue(o, value, path) === undefined);
      if (keyword === 'oneOf' ? matching.length !== 1 : matching.length === 0) {
        return problem(
          `expected value to match ${keyword === 'oneOf' ? 'exactly 1' : 'at least 1'} of the allowed shapes`
        );
      }
    }
  }
  if (typeof value === 'string') {
    const length = codePoints(value);
    if (schema.minLength !== undefined && length < schema.minLength) {
      return problem(
        `value has length [${length}] but it must have a minimum length of [${schema.minLength}].`
      );
    }
    if (schema.maxLength !== undefined && length > schema.maxLength) {
      return problem(
        `value has length [${length}] but it must have a maximum length of [${schema.maxLength}].`
      );
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) {
      return problem(`expected value to match pattern [${schema.pattern}]`);
    }
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      return problem(`Value must be equal to or greater than [${schema.minimum}].`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      return problem(`Value must be equal to or lower than [${schema.maximum}].`);
    }
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      return problem(`Value must be greater than [${schema.exclusiveMinimum}].`);
    }
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) {
      return problem(`Value must be lower than [${schema.exclusiveMaximum}].`);
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      return problem(
        `array size is [${value.length}], but cannot be smaller than [${schema.minItems}]`
      );
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      return problem(
        `array size is [${value.length}], but cannot be greater than [${schema.maxItems}]`
      );
    }
    if (schema.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) {
      return problem('array items must be unique');
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        const nested = validateRouteValue(schema.items, value[i], `${path}.${i}`);
        if (nested) return nested;
      }
    }
  }
  if (isRecord(value)) {
    for (const name of schema.required ?? []) {
      if (!Object.hasOwn(value, name)) {
        return `${formatPath(`${path}.${name}`)}: expected value of type [${describeType(schema.properties?.[name])}] but got [undefined]`;
      }
    }
    for (const [key, child] of Object.entries(value)) {
      const childPath = `${path}.${key}`;
      if (schema.propertyNames) {
        const nested = validateRouteValue(schema.propertyNames, key, `${path}.key("${key}")`);
        if (nested) return nested;
      }
      if (schema.properties && Object.hasOwn(schema.properties, key)) {
        const nested = validateRouteValue(schema.properties[key], child, childPath);
        if (nested) return nested;
      } else if (schema.additionalProperties === false) {
        return `${formatPath(childPath)}: definition for this key is missing`;
      } else if (isRecord(schema.additionalProperties)) {
        const nested = validateRouteValue(schema.additionalProperties, child, childPath);
        if (nested) return nested;
      }
    }
  }
  return undefined;
}

function describeType(schema: RouteSchema | undefined) {
  if (!schema?.type) return 'any';
  return Array.isArray(schema.type) ? schema.type.join('|') : schema.type;
}

// ---------------------------------------------------------------------------------------------
// EBT event schemas
// ---------------------------------------------------------------------------------------------

/** Leaf types of the EBT schema format, as Kibana's analytics client defines them. */
export const EBT_LEAF_TYPES = [
  'keyword',
  'text',
  'date',
  'boolean',
  'long',
  'integer',
  'short',
  'byte',
  'double',
  'float',
] as const;

const EBT_NUMBER_TYPES = ['long', 'integer', 'short', 'byte', 'double', 'float'];
const EBT_INTEGER_TYPES = ['long', 'integer', 'short', 'byte'];

export type EbtValidator = (data: Json) => string | undefined;

interface EbtNode {
  type?: string;
  items?: EbtNode;
  properties?: Record<string, EbtNode>;
  _meta?: { description?: string; optional?: boolean };
}

/**
 * Compiles an EBT root schema (`{ <field>: <schema value> }`). The validator follows the analytics
 * client's own development-mode check: every declared field is required unless
 * `_meta.optional: true`, undeclared fields are refused, `date` takes an ISO 8601 string or epoch
 * milliseconds, `pass_through` takes any JSON. Throws when the schema is not in that format.
 */
export function compileEbtSchema(schema: Json): EbtValidator {
  if (!isRecord(schema)) throw new Error('an EBT schema must be an object of fields');
  checkEbtProperties(schema, '');
  const root: EbtNode = { properties: schema as Record<string, EbtNode> };
  return (data) => validateEbtValue(root, data, '');
}

function checkEbtProperties(properties: Record<string, unknown>, at: string) {
  for (const [name, node] of Object.entries(properties)) {
    checkEbtNode(node, at ? `${at}.${name}` : name);
  }
}

function checkEbtNode(node: unknown, at: string): void {
  if (!isRecord(node)) throw new Error(`EBT schema field "${at}" must be an object`);
  const meta = node._meta;
  if (meta !== undefined) {
    if (!isRecord(meta)) throw new Error(`EBT schema field "${at}": _meta must be an object`);
    for (const key of Object.keys(meta)) {
      if (key !== 'description' && key !== 'optional') {
        throw new Error(`EBT schema field "${at}": unknown _meta key "${key}"`);
      }
    }
  }
  const keys = Object.keys(node).filter((key) => key !== '_meta');
  if (node.type === 'array') {
    if (keys.some((key) => key !== 'type' && key !== 'items')) {
      throw new Error(`EBT schema field "${at}": an array takes only type, items and _meta`);
    }
    checkEbtNode(node.items, `${at}[]`);
  } else if (node.type === 'pass_through' || EBT_LEAF_TYPES.includes(node.type as never)) {
    if (keys.length !== 1)
      throw new Error(`EBT schema field "${at}": a leaf takes only type and _meta`);
    if (typeof (meta as EbtNode['_meta'])?.description !== 'string') {
      throw new Error(`EBT schema field "${at}" needs _meta.description`);
    }
  } else if (node.type === undefined && isRecord(node.properties)) {
    if (keys.length !== 1) {
      throw new Error(`EBT schema field "${at}": an object takes only properties and _meta`);
    }
    checkEbtProperties(node.properties, at);
  } else {
    throw new Error(`EBT schema field "${at}" has an unknown type "${String(node.type)}"`);
  }
}

function validateEbtValue(node: EbtNode, value: Json, at: string): string | undefined {
  const where = at || 'the event';
  if (node.type === 'pass_through') return undefined;
  if (node.type === 'array') {
    if (!Array.isArray(value)) return `${where} must be an array`;
    for (let i = 0; i < value.length; i++) {
      const problem = validateEbtValue(node.items!, value[i], `${at}[${i}]`);
      if (problem) return problem;
    }
    return undefined;
  }
  if (node.properties) {
    if (!isRecord(value)) return `${where} must be an object`;
    for (const [name, child] of Object.entries(node.properties)) {
      const path = at ? `${at}.${name}` : name;
      if (!Object.hasOwn(value, name) || value[name] === undefined) {
        if (child._meta?.optional === true) continue;
        return `${path} is required`;
      }
      const problem = validateEbtValue(child, value[name], path);
      if (problem) return problem;
    }
    const extra = Object.keys(value).find((key) => !Object.hasOwn(node.properties!, key));
    return extra !== undefined
      ? `${at ? `${at}.${extra}` : extra} is not declared in the schema`
      : undefined;
  }
  const type = node.type!;
  if (type === 'boolean')
    return typeof value === 'boolean' ? undefined : `${where} must be a boolean`;
  if (type === 'keyword' || type === 'text') {
    return typeof value === 'string' ? undefined : `${where} must be a string`;
  }
  if (type === 'date') {
    const valid =
      (typeof value === 'string' && !Number.isNaN(Date.parse(value))) ||
      (typeof value === 'number' && Number.isFinite(value));
    return valid ? undefined : `${where} must be a date (ISO 8601 string or epoch milliseconds)`;
  }
  if (EBT_NUMBER_TYPES.includes(type)) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return `${where} must be a number`;
    if (EBT_INTEGER_TYPES.includes(type) && !Number.isInteger(value)) {
      return `${where} must be an integer`;
    }
    return undefined;
  }
  return `${where} has an unknown type`;
}
