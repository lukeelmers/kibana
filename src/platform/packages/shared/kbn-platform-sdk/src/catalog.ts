/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { ModuleVersion } from './versions';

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
  /** Versions this SDK build defines, 1 per major, newest first. The host may serve a subset. */
  readonly versions: readonly ModuleVersion[];
  readonly status: ModuleStatus;
  readonly description: string;
  readonly dispositions: readonly ModuleDisposition[];
  /**
   * Part of the protocol baseline: every host serves it and a plugin may use it without listing it
   * in `needs`. Listing it is allowed and then negotiated like any other module.
   */
  readonly implicit?: boolean;
  /**
   * Contribution kinds (keys of `manifest.contributes`) this module owns.
   * A manifest that contributes a kind must list the owning module in `needs`.
   */
  readonly contributionKinds?: readonly string[];
  /** Event types (values of `manifest.events`) this module emits. The module must be in `needs`. */
  readonly eventTypes?: readonly string[];
  /** Permissions (values of `manifest.permissions`) this module defines. The module must be in `needs`. */
  readonly permissions?: readonly string[];
}

interface EntryOptions {
  implicit?: boolean;
  contributionKinds?: string[];
  eventTypes?: string[];
  permissions?: string[];
}

function entry(
  name: string,
  status: ModuleStatus,
  description: string,
  dispositions: ModuleDisposition[],
  options: EntryOptions = {}
): CatalogEntry {
  return {
    name,
    token: createRemoteToken('core', name),
    versions: ['1.0'],
    status,
    description,
    dispositions,
    ...options,
  };
}

/**
 * The module catalog. Every platform API an out-of-process plugin may use belongs to exactly 1 module.
 * Modules are versioned independently (`"<major>.<minor>"`). Adding a module, a major or a minor does
 * not change the protocol version.
 */
export const MODULE_CATALOG: readonly CatalogEntry[] = [
  // Implemented in this stage.
  entry(
    'logging',
    'implemented',
    'Structured logger in the plugin process; records are re-logged by Kibana under the plugin context.',
    ['local_lib', 'host_call'],
    { implicit: true }
  ),
  entry(
    'config',
    'implemented',
    'Validated plugin configuration, delivered at init.',
    ['local_lib'],
    { implicit: true }
  ),
  entry(
    'http.routes',
    'implemented',
    'Routes declared in the manifest and registered by the host; requests are served by a callback.',
    ['manifest', 'callback'],
    { contributionKinds: ['routes'] }
  ),
  entry(
    'elasticsearch',
    'implemented',
    'Elasticsearch requests as the current user or, with a declared permission, the internal user (proxy mode; direct mode specified).',
    ['direct_es', 'host_call'],
    { permissions: ['elasticsearch.internalUser'] }
  ),
  entry(
    'licensing',
    'implemented',
    'Current license as plain data: snapshot in each callback scope, a host call, and a change event.',
    ['host_call', 'callback'],
    { eventTypes: ['licensing.changed'] }
  ),
  entry('identity', 'implemented', 'Current user of a request scope as plain data.', ['host_call']),

  // Planned. Names and majors are reserved; interfaces are not defined yet.
  entry('savedObjects.client', 'planned', 'Scoped and internal saved objects CRUD.', ['host_call']),
  entry(
    'savedObjects.types',
    'planned',
    'Declare saved object types (mappings, migrations as data) and read the type registry.',
    ['manifest', 'host_call'],
    { contributionKinds: ['savedObjectTypes'] }
  ),
  entry(
    'uiSettings',
    'planned',
    'Declare advanced settings and read them per request.',
    ['manifest', 'host_call'],
    { contributionKinds: ['uiSettings'] }
  ),
  entry(
    'telemetry',
    'planned',
    'Usage collectors (fetch callback), usage counters and EBT events.',
    ['manifest', 'callback', 'host_call']
  ),
  entry('features.privileges', 'planned', 'Declare Kibana features and privileges.', ['manifest'], {
    contributionKinds: ['features'],
  }),
  entry(
    'tasks',
    'planned',
    'Declare task types (runner callback) and schedule, run and remove tasks.',
    ['manifest', 'callback', 'host_call'],
    { contributionKinds: ['tasks'] }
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

/** Every permission a manifest may declare, from the catalog. */
export const SDK_PERMISSIONS: readonly string[] = MODULE_CATALOG.flatMap(
  (e) => e.permissions ?? []
);

/** Every event type a manifest may subscribe to, from the catalog. */
export const SDK_EVENT_TYPES: readonly string[] = MODULE_CATALOG.flatMap((e) => e.eventTypes ?? []);

/** The module that owns a contribution kind, event type or permission. */
export function ownerOf(kind: 'contributionKinds' | 'eventTypes' | 'permissions', value: string) {
  return MODULE_CATALOG.find((e) => e[kind]?.includes(value))?.name;
}
