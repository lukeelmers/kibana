/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { MODULE_CATALOG } from './catalog';
import type { JsonSchema, RouteDeclaration } from './modules/http_routes';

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
  /** Modules the plugin uses, with the major version it was built against. */
  needs: Record<string, number>;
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
}

const PLUGIN_ID_PATTERN = /^[a-z][a-zA-Z0-9]*$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const MODULE_NAME_PATTERN = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)*$/;
const ROUTE_ID_PATTERN = /^[a-zA-Z0-9_.:-]+$/;
const ROUTE_METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const TOP_LEVEL_KEYS = ['id', 'version', 'protocol', 'needs', 'config', 'contributes', 'extensions'];
const ROUTE_KEYS = ['id', 'method', 'path', 'access', 'security', 'versions', 'options', 'schemas'];

/** Contribution kind to the module that owns it, from the catalog. */
function contributionOwners(): Record<string, string> {
  const owners: Record<string, string> = {};
  for (const entry of MODULE_CATALOG) {
    for (const kind of entry.contributionKinds ?? []) {
      owners[kind] = entry.name;
    }
  }
  return owners;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates a manifest. Returns a list of human-readable problems, empty when valid.
 *
 * This mirrors `spec/manifest.schema.json` (a test checks both agree on the examples) and adds the
 * cross-field rules JSON Schema cannot express: unique route ids, unique method+path, and "every
 * contribution kind is owned by a module listed in `needs`".
 */
export function validateManifest(input: unknown): string[] {
  const problems: string[] = [];
  if (!isRecord(input)) {
    return ['manifest must be a JSON object'];
  }

  for (const key of Object.keys(input)) {
    if (!TOP_LEVEL_KEYS.includes(key)) {
      problems.push(`unknown top-level field "${key}"`);
    }
  }

  if (typeof input.id !== 'string' || !PLUGIN_ID_PATTERN.test(input.id)) {
    problems.push('"id" must be a camelCase string');
  }
  if (typeof input.version !== 'string' || !SEMVER_PATTERN.test(input.version)) {
    problems.push('"version" must be a semver string');
  }
  if (input.protocol !== 1) {
    problems.push('"protocol" must be 1');
  }

  const needs = input.needs;
  if (!isRecord(needs)) {
    problems.push('"needs" must be an object of module name to major version');
  } else {
    for (const [name, major] of Object.entries(needs)) {
      if (!MODULE_NAME_PATTERN.test(name)) {
        problems.push(`"needs.${name}" is not a valid module name`);
      }
      if (typeof major !== 'number' || !Number.isInteger(major) || major < 1) {
        problems.push(`"needs.${name}" must be an integer major version >= 1`);
      }
    }
  }

  if (input.config !== undefined && !isRecord(input.config)) {
    problems.push('"config" must be a JSON Schema object');
  }

  if (input.extensions !== undefined) {
    const ext = input.extensions;
    if (
      !isRecord(ext) ||
      !Array.isArray(ext.contributes) ||
      ext.contributes.some((id) => typeof id !== 'string')
    ) {
      problems.push('"extensions.contributes" must be an array of extension point ids');
    }
  }

  const contributes = input.contributes;
  if (!isRecord(contributes)) {
    problems.push('"contributes" must be an object');
    return problems;
  }

  const owners = contributionOwners();
  for (const [kind, value] of Object.entries(contributes)) {
    const owner = owners[kind];
    if (!owner) {
      problems.push(`unknown contribution kind "contributes.${kind}"`);
      continue;
    }
    if (!Array.isArray(value)) {
      problems.push(`"contributes.${kind}" must be an array`);
      continue;
    }
    if (value.length > 0 && isRecord(needs) && needs[owner] === undefined) {
      problems.push(`"contributes.${kind}" requires "needs.${owner}"`);
    }
  }

  if (Array.isArray(contributes.routes)) {
    problems.push(...validateRoutes(contributes.routes));
  }

  return problems;
}

function validateRoutes(routes: unknown[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const endpoints = new Set<string>();

  routes.forEach((route, index) => {
    const at = `contributes.routes[${index}]`;
    if (!isRecord(route)) {
      problems.push(`"${at}" must be an object`);
      return;
    }
    for (const key of Object.keys(route)) {
      if (!ROUTE_KEYS.includes(key)) {
        problems.push(`unknown field "${at}.${key}"`);
      }
    }
    if (typeof route.id !== 'string' || !ROUTE_ID_PATTERN.test(route.id)) {
      problems.push(`"${at}.id" must be a string of letters, digits, "_", ".", ":" or "-"`);
    } else if (ids.has(route.id)) {
      problems.push(`duplicate route id "${route.id}"`);
    } else {
      ids.add(route.id);
    }
    if (typeof route.method !== 'string' || !ROUTE_METHODS.includes(route.method)) {
      problems.push(`"${at}.method" must be one of ${ROUTE_METHODS.join(', ')}`);
    }
    if (typeof route.path !== 'string' || !route.path.startsWith('/')) {
      problems.push(`"${at}.path" must be a string starting with "/"`);
    }
    if (typeof route.method === 'string' && typeof route.path === 'string') {
      const endpoint = `${route.method} ${route.path}`;
      if (endpoints.has(endpoint)) {
        problems.push(`duplicate route "${endpoint}"`);
      }
      endpoints.add(endpoint);
    }
    if (route.access !== undefined && route.access !== 'public' && route.access !== 'internal') {
      problems.push(`"${at}.access" must be "public" or "internal"`);
    }
    problems.push(...validateSecurity(route.security, `${at}.security`));
    if (
      route.versions !== undefined &&
      (!Array.isArray(route.versions) ||
        route.versions.length === 0 ||
        route.versions.some((v) => typeof v !== 'string'))
    ) {
      problems.push(`"${at}.versions" must be a non-empty array of strings`);
    }
    if (route.options !== undefined && !isRecord(route.options)) {
      problems.push(`"${at}.options" must be an object`);
    }
    if (route.schemas !== undefined && !isRecord(route.schemas)) {
      problems.push(`"${at}.schemas" must be an object`);
    }
  });

  return problems;
}

function validateSecurity(security: unknown, at: string): string[] {
  if (!isRecord(security) || !isRecord(security.authz)) {
    return [`"${at}.authz" is required`];
  }
  const { authz, authc } = security;
  const problems: string[] = [];
  if ('requiredPrivileges' in authz) {
    if (!Array.isArray(authz.requiredPrivileges) || authz.requiredPrivileges.length === 0) {
      problems.push(`"${at}.authz.requiredPrivileges" must be a non-empty array`);
    }
  } else if (authz.enabled !== false || typeof authz.reason !== 'string' || !authz.reason) {
    problems.push(
      `"${at}.authz" must have "requiredPrivileges" or "enabled: false" with a "reason"`
    );
  }
  if (authc !== undefined) {
    if (!isRecord(authc)) {
      problems.push(`"${at}.authc" must be an object`);
    } else if (authc.enabled !== true && (typeof authc.reason !== 'string' || !authc.reason)) {
      problems.push(`"${at}.authc" needs a "reason" unless "enabled" is true`);
    }
  }
  return problems;
}
