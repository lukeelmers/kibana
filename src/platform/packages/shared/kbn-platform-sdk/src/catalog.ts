/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * Identity of a capability, in the shape used by `core.remote` (remotable).
 * `id` is always `${owner}.${name}`.
 */
export interface RemoteToken {
  readonly owner: string;
  readonly name: string;
  readonly id: string;
}

export function createRemoteToken(owner: string, name: string): RemoteToken {
  return { owner, name, id: `${owner}.${name}` };
}

/**
 * How a platform API reaches the plugin, using the dispositions from the SDK surface audit.
 * - `manifest`: declared as data, registered by the host at setup without running plugin code
 * - `host_call`: plugin calls the host (plugin to host API)
 * - `callback`: host calls the plugin (plugin API), keyed by an id from the manifest
 * - `local_lib`: implemented inside the plugin process, no round trip
 * - `direct_es`: plugin talks to Elasticsearch (proxied through the host in protocol 1)
 */
export type ModuleDisposition = 'manifest' | 'host_call' | 'callback' | 'local_lib' | 'direct_es';

export type ModuleStatus = 'implemented' | 'planned';

export interface CatalogEntry {
  /** Dotted module name, e.g. `http.routes`. */
  readonly name: string;
  readonly token: RemoteToken;
  /** Major versions this SDK build defines. The host may serve a subset. */
  readonly majors: readonly number[];
  readonly status: ModuleStatus;
  readonly description: string;
  readonly dispositions: readonly ModuleDisposition[];
  /**
   * Contribution kinds (keys of `manifest.contributes`) this module owns.
   * A manifest that contributes a kind must list the owning module in `needs`.
   */
  readonly contributionKinds?: readonly string[];
}

function entry(
  name: string,
  status: ModuleStatus,
  description: string,
  dispositions: ModuleDisposition[],
  contributionKinds?: string[]
): CatalogEntry {
  return {
    name,
    token: createRemoteToken('core', name),
    majors: [1],
    status,
    description,
    dispositions,
    ...(contributionKinds ? { contributionKinds } : {}),
  };
}

/**
 * The module catalog. Every platform API an out-of-process plugin may use belongs to exactly 1 module.
 * Modules are versioned independently by integer major. Adding a module or a major does not change
 * the protocol version.
 */
export const MODULE_CATALOG: readonly CatalogEntry[] = [
  // Implemented in this stage.
  entry(
    'logging',
    'implemented',
    'Structured logger in the plugin process; records are re-logged by Kibana under the plugin context.',
    ['local_lib', 'host_call']
  ),
  entry(
    'config',
    'implemented',
    'Validated plugin configuration, delivered once at init.',
    ['local_lib']
  ),
  entry(
    'http.routes',
    'implemented',
    'Routes declared in the manifest and registered by the host; requests are served by a callback.',
    ['manifest', 'callback'],
    ['routes']
  ),
  entry(
    'elasticsearch',
    'implemented',
    'Elasticsearch requests as the current user or the internal user (proxy mode; direct mode specified).',
    ['direct_es', 'host_call']
  ),
  entry(
    'licensing',
    'implemented',
    'Current license as plain data: snapshot in each callback scope, plus an unscoped host call.',
    ['host_call']
  ),
  entry('identity', 'implemented', 'Current user of a request scope as plain data.', ['host_call']),

  // Planned. Names and majors are reserved; interfaces are not defined yet.
  entry(
    'savedObjects.client',
    'planned',
    'Scoped and internal saved objects CRUD.',
    ['host_call']
  ),
  entry(
    'savedObjects.types',
    'planned',
    'Declare saved object types (mappings, migrations as data) and read the type registry.',
    ['manifest', 'host_call'],
    ['savedObjectTypes']
  ),
  entry(
    'uiSettings',
    'planned',
    'Declare advanced settings and read them per request.',
    ['manifest', 'host_call'],
    ['uiSettings']
  ),
  entry(
    'telemetry',
    'planned',
    'Usage collectors (fetch callback), usage counters and EBT events.',
    ['manifest', 'callback', 'host_call']
  ),
  entry(
    'features.privileges',
    'planned',
    'Declare Kibana features and privileges.',
    ['manifest'],
    ['features']
  ),
  entry(
    'tasks',
    'planned',
    'Declare task types (runner callback) and schedule, run and remove tasks.',
    ['manifest', 'callback', 'host_call'],
    ['tasks']
  ),
  entry(
    'agentic.extensions',
    'planned',
    'Agent Builder tools, skills and attachments; workflow step definitions.',
    ['manifest', 'callback']
  ),
  entry('capabilities', 'planned', 'Capability providers and switchers.', ['manifest', 'callback']),
  entry('spaces', 'planned', 'Active space and space metadata for a request.', ['host_call']),
  entry(
    'security.authz',
    'planned',
    'Privilege checks and authorization actions for the current user.',
    ['host_call']
  ),
  entry(
    'actions.connectorTypes',
    'planned',
    'Declare connector types (executor callback) and execute connectors.',
    ['manifest', 'callback', 'host_call']
  ),
  entry(
    'alerting.ruleTypes',
    'planned',
    'Declare rule types (executor callback) and the executor services.',
    ['manifest', 'callback', 'host_call']
  ),
  entry('featureFlags', 'planned', 'Feature flag reads.', ['host_call']),
  entry(
    'encryptedSavedObjects',
    'planned',
    'Encrypted saved object type declarations and the decrypting client.',
    ['manifest', 'host_call']
  ),
];

export function getCatalogEntry(name: string): CatalogEntry | undefined {
  return MODULE_CATALOG.find((e) => e.name === name);
}

/** Formats a module reference the way the docs and errors write it, e.g. `http.routes@1`. */
export function formatModuleRef(name: string, major: number): string {
  return `${name}@${major}`;
}
