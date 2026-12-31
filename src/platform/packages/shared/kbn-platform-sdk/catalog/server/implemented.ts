/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * Catalog entries for 6 modules implemented on the PoC branch: logging, config, http.routes,
 * elasticsearch, licensing and identity. Their wire types live in `../../src/modules/*` and are
 * normative; this file only restates them as host call and callback interfaces, records which
 * Kibana APIs they replace, and specifies operations a later minor would add. Those proposed
 * operations carry `status: 'specified'`, so the coverage curve does not count them as built.
 *
 * Synced against the implementation branch `kibana-split-poc` at 632c41f97152. That branch has
 * `elasticsearch` at 1.1 (`as: taskUser`), which this catalog's base commit does not have yet, so
 * the 1.1 request type is restated here.
 */

import type { CallbackEnvelope } from '../../src/protocol';
import type { ElasticsearchRequest, ElasticsearchResponse } from '../../src/modules/elasticsearch';
import type {
  HttpRoutesInvokeRequest,
  HttpRoutesInvokeResponse,
  RouteDeclaration,
} from '../../src/modules/http_routes';
import type {
  IdentityGetCurrentUserRequest,
  IdentityGetCurrentUserResponse,
} from '../../src/modules/identity';
import type {
  LicenseType,
  LicensingGetLicenseRequest,
  LicensingGetLicenseResponse,
} from '../../src/modules/licensing';
import type { LoggingWriteRequest, LoggingWriteResponse } from '../../src/modules/logging';
import type { EpochMillis, JsonObject, None } from '../types';
import { defineModule } from '../types';

// ---------------------------------------------------------------------------
// logging@1 (implemented, implicit)
// ---------------------------------------------------------------------------

export interface LoggingHostCalls {
  /**
   * Ships log records produced in a scope to Kibana's log pipeline (url placement; child_process
   * placement uses stdout lines instead). The logger itself is a local library.
   *
   * Replaces the transport behind `initContext.logger.get` (167 plugins) and the `type.Logger.*`
   * family (156 plugins), which stay local calls in the plugin process.
   */
  write(params: LoggingWriteRequest): Promise<LoggingWriteResponse>;
}

export const LOGGING_MODULE = defineModule<LoggingHostCalls, None, None>({
  name: 'logging',
  side: 'server',
  version: '1.0',
  status: 'implemented',
  kinds: ['local_lib', 'host_calls'],
  owner: '@elastic/kibana-core',
  description: 'Structured logger in the plugin process; records are re-logged by Kibana.',
  contributions: {},
  hostCalls: {
    write: {
      summary: 'Ship log records to Kibana.',
      replaces: [
        { api: 'initContext.logger.get', plugins: 167 },
        { api: 'type.Logger.*', plugins: 156 },
      ],
      since: '1.0',
      scope: 'any',
    },
  },
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    { api: 'initContext.logger', plugins: 8, how: 'Local logger factory.' },
  ],
  omitted: [],
});

// ---------------------------------------------------------------------------
// config@1 (implemented, implicit)
// ---------------------------------------------------------------------------

export const CONFIG_MODULE = defineModule<None, None, None>({
  name: 'config',
  side: 'server',
  version: '1.0',
  status: 'implemented',
  kinds: ['local_lib'],
  owner: '@elastic/kibana-core',
  description: 'Validated plugin config and static host facts, delivered at init. No host calls.',
  contributions: {},
  hostCalls: {},
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    {
      api: 'initContext.config.*',
      plugins: 111,
      how: 'Delivered at init and read locally. Config does not change while the process runs; the legacy path config is not delivered.',
    },
    {
      api: 'initContext.env.*',
      plugins: 83,
      how: 'host info: kibanaVersion, buildFlavor, dev, instanceId.',
    },
    {
      api: 'initContext.node.roles',
      plugins: 3,
      how: 'host info (1.1): node roles of the Kibana that opened the scope.',
      status: 'specified',
    },
    {
      api: 'core.setup.getStartServices',
      plugins: 103,
      how: 'No lifecycle split: every host call is available in every scope.',
    },
    {
      api: 'core.setup.http.basePath*',
      plugins: 30,
      how: 'host info (1.1): publicBaseUrl and serverBasePath; local helpers prepend and remove.',
      status: 'specified',
    },
    {
      api: 'core.start.http.basePath*',
      plugins: 17,
      how: 'host info (1.1), same as setup.',
      status: 'specified',
    },
    {
      api: 'core.setup.http.getServerInfo',
      plugins: 10,
      how: 'host info (1.1): protocol, hostname, port, name.',
      status: 'specified',
    },
    {
      api: 'core.start.http.getServerInfo',
      plugins: 4,
      how: 'host info (1.1).',
      status: 'specified',
    },
    {
      api: 'core.setup.http.staticAssets*',
      plugins: 4,
      how: 'Local helper over host info serverBasePath.',
      status: 'specified',
    },
    {
      api: 'core.setup.docLinks*',
      plugins: 12,
      how: 'Local library (@kbn/doc-links) keyed by host info kibanaVersion.',
    },
    {
      api: 'plugin.cloud.*',
      plugins: 41,
      how: 'host info (1.1): a cloud object with the deployment and serverless project facts the cloud plugin exposes as getters.',
      status: 'specified',
    },
    {
      api: 'plugin.cps.setup.getCpsEnabled',
      plugins: 10,
      how: 'host info (1.1): cps.enabled.',
      status: 'specified',
    },
  ],
  omitted: [],
  notes: [
    'config@1.1 adds fields to host info (publicBaseUrl, serverBasePath, server info, cloud and serverless facts). Adding optional fields to an init payload is a minor.',
  ],
});

// ---------------------------------------------------------------------------
// http.routes@1 (implemented)
// ---------------------------------------------------------------------------

export interface HttpRoutesContributions {
  /** Owned by `http.routes`. Core registry, no extension point. */
  routes: RouteDeclaration[];
}

/** The callback body minus the scope envelope. */
export type HttpRoutesInvokeInput = Omit<HttpRoutesInvokeRequest, keyof CallbackEnvelope>;

export interface HttpRoutesCallbacks {
  /**
   * Serves 1 request to a declared route in a request scope.
   *
   * Replaces the handlers passed to `core.http.router.get` (78 plugins),
   * `core.http.router.post` (77 plugins), `core.http.router.versioned.get` (51 plugins),
   * `core.http.router.versioned.post` (50 plugins), `core.http.router.versioned.put` (37 plugins),
   * `core.http.router.put` (36 plugins), `core.http.router.delete` (35 plugins),
   * `core.http.router.versioned.delete` (33 plugins), `core.http.router.versioned.patch`
   * (10 plugins) and `core.http.router.patch` (8 plugins).
   */
  invoke(input: HttpRoutesInvokeInput): Promise<HttpRoutesInvokeResponse>;
}

export const HTTP_ROUTES_MODULE = defineModule<None, HttpRoutesCallbacks, HttpRoutesContributions>({
  name: 'http.routes',
  side: 'server',
  version: '1.0',
  status: 'implemented',
  kinds: ['manifest', 'callbacks'],
  owner: '@elastic/kibana-core',
  description: 'Routes declared in the manifest, served by callback in a request scope.',
  contributions: {
    routes: {
      summary: 'Route declarations with core security config.',
      replaces: [
        { api: 'core.setup.http.createRouter', plugins: 130 },
        { api: 'core.http.router.versioned', plugins: 6 },
      ],
      since: '1.0',
    },
  },
  hostCalls: {},
  callbacks: {
    invoke: {
      summary: 'Serve 1 request to a declared route.',
      replaces: [
        { api: 'core.http.router.get', plugins: 78 },
        { api: 'core.http.router.post', plugins: 77 },
        { api: 'core.http.router.versioned.get', plugins: 51 },
        { api: 'core.http.router.versioned.post', plugins: 50 },
        { api: 'core.http.router.versioned.put', plugins: 37 },
        { api: 'core.http.router.put', plugins: 36 },
        { api: 'core.http.router.delete', plugins: 35 },
        { api: 'core.http.router.versioned.delete', plugins: 33 },
        { api: 'core.http.router.versioned.patch', plugins: 10 },
        { api: 'core.http.router.patch', plugins: 8 },
      ],
      since: '1.0',
      scope: 'request',
    },
  },
  permissions: [],
  coveredWithoutOperation: [
    {
      api: 'core.http.router.handleLegacyErrors',
      plugins: 14,
      how: 'Local helper in the runtime that maps thrown errors to responses.',
    },
    {
      api: 'core.setup.http.registerRouteHandlerContext',
      plugins: 30,
      how: 'Redesigned as a local library: the plugin builds its own per-request context from the scope inside its process. Cross-plugin readers of `context.<name>` exist for actions (alerting, monitoring), alerting (ml, monitoring, workflows_management), lists (security_solution), licensing (6 plugins, served by the licensing module), and search and savedQuery (data). Those owners need a module or a contract before their readers can move.',
      redesign: 'registerRouteHandlerContext',
    },
  ],
  omitted: [
    {
      api: 'core.setup.http.registerOnPreResponse',
      plugins: 4,
      reason:
        'HTTP interceptors run on every Kibana request; a round trip per request is not acceptable. They stay in Kibana.',
    },
    {
      api: 'core.setup.http.registerOnPostAuth',
      plugins: 4,
      reason: 'Same as registerOnPreResponse.',
    },
    {
      api: 'core.setup.http.registerOnPreAuth',
      plugins: 2,
      reason: 'Same as registerOnPreResponse.',
    },
  ],
  notes: [
    'Streaming responses, multipart uploads and binary bodies need a transport beyond JSON. 1.1 candidate: a streamed body type for SSE responses.',
  ],
});

// ---------------------------------------------------------------------------
// elasticsearch@1 (implemented)
// ---------------------------------------------------------------------------

/**
 * `elasticsearch@1.1` request: 1.0 plus `as: taskUser`, which needs a background scope opened for a
 * task run whose instance has credentials (`scope.task.hasCredentials`) and runs with the API key
 * Task Manager keeps for the task (kibana-split-poc `src/modules/elasticsearch.ts`).
 */
export type ElasticsearchRequestV11 = Omit<ElasticsearchRequest, 'as'> & {
  as: 'currentUser' | 'internalUser' | 'taskUser';
};

export interface ElasticsearchHostCalls {
  /**
   * Runs 1 Elasticsearch request as the current user (request scope), the internal user
   * (`elasticsearch.internalUser` permission) or the task user (1.1, a task scope with
   * credentials). Language runtimes wrap it in their usual client.
   *
   * Replaces `type.IScopedClusterClient.asCurrentUser*` (114 plugins),
   * `core.requestContext.elasticsearch.client` (97 plugins),
   * `core.start.elasticsearch.client.asInternalUser` (56 plugins),
   * `type.IScopedClusterClient.asInternalUser*` (44 plugins),
   * `core.start.elasticsearch.client.asScoped` (42 plugins),
   * `type.IClusterClient.asScoped` (11 plugins), `type.IClusterClient.asInternalUser` (7 plugins)
   * and every endpoint of `type.ElasticsearchClient.*` (128 plugins). The `*` families include
   * endpoints the audit recorded through the scoped client path (e.g. `asCurrentUser.esql`).
   */
  request(params: ElasticsearchRequestV11): Promise<ElasticsearchResponse>;
}

export const ELASTICSEARCH_MODULE = defineModule<ElasticsearchHostCalls, None, None>({
  name: 'elasticsearch',
  side: 'server',
  version: '1.1',
  status: 'implemented',
  kinds: ['host_calls'],
  owner: '@elastic/kibana-core',
  description:
    'Elasticsearch requests as the current user, the task user (1.1) or, with a permission, the internal user.',
  contributions: {},
  hostCalls: {
    request: {
      summary: 'Run 1 Elasticsearch request.',
      replaces: [
        { api: 'type.IScopedClusterClient.asCurrentUser*', plugins: 114 },
        { api: 'core.requestContext.elasticsearch.client', plugins: 97 },
        { api: 'core.start.elasticsearch.client.asInternalUser', plugins: 56 },
        { api: 'type.IScopedClusterClient.asInternalUser*', plugins: 44 },
        { api: 'core.start.elasticsearch.client.asScoped', plugins: 42 },
        { api: 'type.IClusterClient.asScoped', plugins: 11 },
        { api: 'type.IClusterClient.asInternalUser', plugins: 7 },
        { api: 'type.ElasticsearchClient.*', plugins: 128 },
      ],
      since: '1.0',
      scope: 'any',
      permission: 'elasticsearch.internalUser',
    },
  },
  callbacks: {},
  permissions: [
    { name: 'elasticsearch.internalUser', summary: 'Run requests as the internal user.' },
  ],
  coveredWithoutOperation: [
    { api: 'core.start.elasticsearch.client', plugins: 13, how: 'The runtime client.' },
  ],
  omitted: [
    {
      api: 'type.IScopedClusterClient.asSecondaryAuthUser',
      plugins: 13,
      reason:
        '1.2 candidate (1.1 is taken by `as: taskUser`): `as: secondaryAuthUser` needs the host to forward the end user credential as `es-secondary-authorization`. After the catalog it is the top server blocker that is a single op (13 plugins, the only blocker for 4).',
    },
  ],
});

// ---------------------------------------------------------------------------
// licensing@1 (implemented; 1.1 operations specified)
// ---------------------------------------------------------------------------

export interface LicensedFeatureDeclaration {
  /** Feature name shown in the license feature usage API. */
  name: string;
  minimumLicense: LicenseType;
}

export interface LicensingContributions {
  /** Owned by `licensing` (1.1). Core registry, no extension point. */
  licensedFeatures: LicensedFeatureDeclaration[];
}

export interface NotifyFeatureUsageParams {
  featureName: string;
  usedAt?: EpochMillis;
}

export interface LicensingHostCalls {
  /**
   * The current license. The same snapshot is in every scope envelope, so most plugins never
   * call this.
   *
   * Replaces `plugin.licensing.start.getLicense` (19 plugins), `plugin.licensing.start.license$`
   * (15 plugins), `plugin.licensing.setup.license$` (9 plugins) and
   * `plugin.licensing.requestContext.license` (8 plugins).
   */
  getLicense(params: LicensingGetLicenseRequest): Promise<LicensingGetLicenseResponse>;
  /**
   * Records that a licensed feature was used (1.1).
   *
   * Replaces `plugin.licensing.start.featureUsage.notifyUsage` (5 plugins).
   */
  notifyFeatureUsage(params: NotifyFeatureUsageParams): Promise<void>;
}

export const LICENSING_MODULE = defineModule<LicensingHostCalls, None, LicensingContributions>({
  name: 'licensing',
  side: 'server',
  version: '1.0',
  status: 'implemented',
  kinds: ['host_calls', 'events', 'manifest'],
  owner: '@elastic/kibana-core',
  description:
    'License snapshot in every scope, a host call, a change event; feature usage in 1.1.',
  contributions: {
    licensedFeatures: {
      summary: 'Licensed features for the feature usage API (1.1).',
      replaces: [{ api: 'plugin.licensing.setup.featureUsage.register', plugins: 6 }],
      since: '1.1',
      status: 'specified',
    },
  },
  hostCalls: {
    getLicense: {
      summary: 'The current license.',
      replaces: [
        { api: 'plugin.licensing.start.getLicense', plugins: 19 },
        { api: 'plugin.licensing.start.license$', plugins: 15 },
        { api: 'plugin.licensing.setup.license$', plugins: 9 },
        { api: 'plugin.licensing.requestContext.license', plugins: 8 },
      ],
      since: '1.0',
      scope: 'any',
    },
    notifyFeatureUsage: {
      summary: 'Record use of a licensed feature.',
      replaces: [{ api: 'plugin.licensing.start.featureUsage.notifyUsage', plugins: 5 }],
      since: '1.1',
      status: 'specified',
      scope: 'any',
    },
  },
  callbacks: {},
  permissions: [],
  events: ['licensing.changed'],
  coveredWithoutOperation: [
    {
      api: 'plugin.licensing.setup.license$.subscribe',
      plugins: 10,
      how: 'licensing.changed event.',
    },
    {
      api: 'plugin.licensing.start.license$.subscribe',
      plugins: 5,
      how: 'licensing.changed event.',
    },
    { api: 'plugin.licensing.start.license$.pipe', plugins: 3, how: 'licensing.changed event.' },
    {
      api: 'plugin.licensing.requestContext.license.hasAtLeast',
      plugins: 6,
      how: 'Local helper isLicenseAtLeast over the scope snapshot.',
    },
    {
      api: 'plugin.licensing.requestContext.license.check',
      plugins: 2,
      how: 'Local helper over the scope snapshot.',
    },
  ],
  omitted: [],
});

// ---------------------------------------------------------------------------
// identity@1 (implemented; 1.1 operations specified)
// ---------------------------------------------------------------------------

export interface UserProfileSummary {
  uid: string;
  user: { username: string; email?: string; full_name?: string };
  data?: JsonObject;
}

export interface BulkGetUserProfilesParams {
  uids: string[];
  /** Data paths to return, e.g. `avatar`. */
  dataPath?: string;
}

export interface SuggestUserProfilesParams {
  name: string;
  size?: number;
  /** Only users with these Kibana privileges in the scope's space. */
  requiredPrivileges?: { spaceId: string; privileges: { kibana: string[] } };
}

export interface AuditEventWire {
  message: string;
  event: {
    action: string;
    category?: string[];
    type?: string[];
    outcome?: 'success' | 'failure' | 'unknown';
  };
  /** Kibana fields, e.g. `{ saved_object: { type, id } }`. */
  kibana?: JsonObject;
  error?: { code?: string; message?: string };
}

export interface CreateApiKeyParams {
  name: string;
  expiration?: string;
  roleDescriptors: JsonObject;
  metadata?: JsonObject;
  /** `grant` creates the key for the current user with Kibana's credentials (grantAsInternalUser). */
  mode: 'create' | 'grant';
}

export interface CreateApiKeyResult {
  id: string;
  name: string;
  /** Returned once. The plugin is responsible for storing it (encryptedSavedObjects). */
  apiKey: string;
  encoded: string;
}

export interface InvalidateApiKeysParams {
  ids: string[];
}

export interface IdentityHostCalls {
  /**
   * The current user of a request scope.
   *
   * Replaces `core.requestContext.security.authc.getCurrentUser` (23 plugins),
   * `core.start.security.authc.getCurrentUser` (23 plugins) and
   * `plugin.security.start.authc.getCurrentUser` (6 plugins).
   */
  getCurrentUser(params: IdentityGetCurrentUserRequest): Promise<IdentityGetCurrentUserResponse>;
  /**
   * User profiles by uid (1.1).
   *
   * Replaces `core.start.userProfile.bulkGet` (4 plugins) and
   * `plugin.security.start.userProfiles.bulkGet` (2 plugins).
   */
  bulkGetUserProfiles(
    params: BulkGetUserProfilesParams
  ): Promise<{ profiles: UserProfileSummary[] }>;
  /**
   * User profile suggestions for assignee pickers (1.1).
   *
   * Replaces `core.start.userProfile.suggest` (4 plugins) and
   * `plugin.security.start.userProfiles.suggest` (3 plugins).
   */
  suggestUserProfiles(
    params: SuggestUserProfilesParams
  ): Promise<{ profiles: UserProfileSummary[] }>;
  /**
   * Writes 1 audit event, attributed to the scope's user and request (1.1).
   *
   * Replaces `plugin.security.setup.audit.asScoped` (6 plugins),
   * `core.requestContext.security.audit.logger` (5 plugins) and
   * `core.start.security.audit.asScoped` (5 plugins).
   */
  logAuditEvent(params: { event: AuditEventWire }): Promise<void>;
  /**
   * Creates or grants an API key (1.1). Needs the `identity.apiKeys` permission.
   *
   * Replaces `core.start.security.authc.apiKeys` (9 plugins) and
   * `plugin.security.start.authc.apiKeys` (6 plugins).
   */
  createApiKey(params: CreateApiKeyParams): Promise<CreateApiKeyResult>;
  /**
   * Invalidates API keys the plugin created (1.1). Needs the `identity.apiKeys` permission.
   *
   * Replaces `core.start.security.authc.apiKeys` (9 plugins).
   */
  invalidateApiKeys(params: InvalidateApiKeysParams): Promise<{ invalidated: string[] }>;
}

export const IDENTITY_MODULE = defineModule<IdentityHostCalls, None, None>({
  name: 'identity',
  side: 'server',
  version: '1.0',
  status: 'implemented',
  kinds: ['host_calls'],
  owner: '@elastic/kibana-security',
  description: 'Current user; user profiles, audit events and API keys in 1.1.',
  contributions: {},
  hostCalls: {
    getCurrentUser: {
      summary: 'Current user of a request scope.',
      replaces: [
        { api: 'core.requestContext.security.authc.getCurrentUser', plugins: 23 },
        { api: 'core.start.security.authc.getCurrentUser', plugins: 23 },
        { api: 'plugin.security.start.authc.getCurrentUser', plugins: 6 },
      ],
      since: '1.0',
      scope: 'request',
    },
    bulkGetUserProfiles: {
      summary: 'User profiles by uid.',
      replaces: [
        { api: 'core.start.userProfile.bulkGet', plugins: 4 },
        { api: 'plugin.security.start.userProfiles.bulkGet', plugins: 2 },
      ],
      since: '1.1',
      status: 'specified',
      scope: 'any',
    },
    suggestUserProfiles: {
      summary: 'User profile suggestions.',
      replaces: [
        { api: 'core.start.userProfile.suggest', plugins: 4 },
        { api: 'plugin.security.start.userProfiles.suggest', plugins: 3 },
      ],
      since: '1.1',
      status: 'specified',
      scope: 'request',
    },
    logAuditEvent: {
      summary: 'Write 1 audit event.',
      replaces: [
        { api: 'plugin.security.setup.audit.asScoped', plugins: 6 },
        { api: 'core.requestContext.security.audit.logger', plugins: 5 },
        { api: 'core.start.security.audit.asScoped', plugins: 5 },
      ],
      since: '1.1',
      status: 'specified',
      scope: 'any',
    },
    createApiKey: {
      summary: 'Create or grant an API key.',
      replaces: [
        { api: 'core.start.security.authc.apiKeys', plugins: 9 },
        { api: 'plugin.security.start.authc.apiKeys', plugins: 6 },
      ],
      since: '1.1',
      status: 'specified',
      scope: 'request',
      permission: 'identity.apiKeys',
    },
    invalidateApiKeys: {
      summary: 'Invalidate API keys.',
      replaces: [{ api: 'core.start.security.authc.apiKeys', plugins: 9 }],
      since: '1.1',
      status: 'specified',
      scope: 'any',
      permission: 'identity.apiKeys',
    },
  },
  callbacks: {},
  permissions: [
    { name: 'identity.apiKeys', summary: 'Create, grant and invalidate API keys (1.1).' },
  ],
  coveredWithoutOperation: [
    {
      api: 'core.start.security.authc.getPrincipal',
      plugins: 8,
      how: 'scope.principal in every request scope envelope.',
    },
    {
      api: 'core.start.userProfile.getCurrentProfileId',
      plugins: 5,
      how: 'scope.principal.profile_uid.',
    },
    {
      api: 'core.start.userProfile.getCurrent',
      plugins: 5,
      how: 'bulkGetUserProfiles with scope.principal.profile_uid.',
      status: 'specified',
    },
    {
      api: 'plugin.security.setup.license.isEnabled',
      plugins: 7,
      how: 'getCurrentUser returns null when security is disabled.',
    },
  ],
  omitted: [
    {
      api: 'core.start.security.serviceAccounts.isEnabled',
      plugins: 6,
      reason:
        'Workload identities are a Fleet and Agent Builder concern; revisit with the restricted credential work.',
    },
    {
      api: 'core.start.security.audit.withoutRequest',
      plugins: 3,
      reason:
        'logAuditEvent in a background scope covers it once background audit attribution is specified.',
    },
  ],
});
