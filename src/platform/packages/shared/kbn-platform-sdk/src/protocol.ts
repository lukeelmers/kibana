/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { HostInfo } from './modules/config';
import type {
  ElasticsearchAccess,
  ElasticsearchRequest,
  ElasticsearchResponse,
} from './modules/elasticsearch';
import type { HttpRoutesInvokeRequest, HttpRoutesInvokeResponse } from './modules/http_routes';
import type {
  IdentityGetCurrentUserRequest,
  IdentityGetCurrentUserResponse,
  Principal,
} from './modules/identity';
import type {
  LicenseSnapshot,
  LicensingChangedEvent,
  LicensingGetLicenseRequest,
  LicensingGetLicenseResponse,
} from './modules/licensing';
import type { LogLevel, LoggingWriteRequest, LoggingWriteResponse } from './modules/logging';
import type {
  ContractEmitRequest,
  ContractEmitResponse,
  ContractInvokeRequest,
  ContractInvokeResponse,
} from './modules/contract';
import type {
  FeatureFlagsChangedEvent,
  FeatureFlagsGetValueRequest,
  FeatureFlagsGetValueResponse,
} from './modules/feature_flags';
import type {
  SavedObjectData,
  SavedObjectsBulkCreateRequest,
  SavedObjectsBulkDeleteRequest,
  SavedObjectsBulkGetRequest,
  SavedObjectsBulkUpdateRequest,
  SavedObjectsClosePointInTimeRequest,
  SavedObjectsCreateRequest,
  SavedObjectsDeleteRequest,
  SavedObjectsError,
  SavedObjectsFindRequest,
  SavedObjectsFindResult,
  SavedObjectsGetRequest,
  SavedObjectsOpenPointInTimeRequest,
  SavedObjectsOutcome,
  SavedObjectsUpdateRequest,
} from './modules/saved_objects';
import type {
  TaskScopeData,
  TasksByIdRequest,
  TasksEnsureScheduledRequest,
  TasksEnsureScheduledResponse,
  TasksRemoveIfExistsResponse,
  TasksRunRequest,
  TasksRunResponse,
  TasksRunSoonResponse,
} from './modules/tasks';
import type {
  TelemetryReportEventRequest,
  TelemetryReportEventResponse,
} from './modules/telemetry';
import type { PluginManifest } from './manifest';
import type { ModuleVersion } from './versions';

/** The wire protocol version. Bumped only for changes to framing, auth or scope semantics. */
export const PROTOCOL_VERSION = 1 as const;

/**
 * HTTP headers of the protocol (lower-cased).
 * - Host to plugin: `authorization: Bearer <shared secret>` on every operation except health.
 * - Plugin to host: `authorization: Bearer <shared secret>` and `kbn-sdk-scope: <scope token>`.
 */
export const SDK_HEADERS = {
  authorization: 'authorization',
  scope: 'kbn-sdk-scope',
} as const;

/**
 * Environment variables a host sets for a plugin process it spawns. A service started
 * independently (url placement) is configured by its operator with the same names.
 * The host API address is not here: it travels in every callback envelope.
 */
export const SDK_ENV = {
  /** Shared secret for this plugin (at least 32 characters; a spawned process gets 43 base64url). */
  secret: 'KBN_SDK_SECRET',
  /** Interface the plugin listens on. Defaults to `127.0.0.1`. */
  listenHost: 'KBN_SDK_LISTEN_HOST',
  /** Port the plugin listens on. Defaults to 0 (ephemeral). */
  listenPort: 'KBN_SDK_LISTEN_PORT',
  /** `stdin`: exit when stdin closes (the parent died). Set by hosts that spawn the process. */
  parentWatch: 'KBN_SDK_PARENT_WATCH',
  /**
   * `stdout` or `host`: where log records go. Kibana sets `stdout` for processes it spawns. When it
   * is not set, a runtime follows `stdoutCaptured` from init.
   */
  logTransport: 'KBN_SDK_LOG_TRANSPORT',
} as const;

/**
 * The readiness line a spawned plugin process prints on stdout once it listens. The host uses the
 * first stdout line that parses as JSON with `type: "ready"`; `pluginId` and `protocol` must match.
 * Every other JSON stdout line with `type: "log"` is a log record.
 */
export interface ReadyLine {
  type: 'ready';
  pluginId: string;
  protocol: number;
  port: number;
}

/**
 * - `request`: opened for 1 Kibana request (an HTTP request to a manifest route, or the request a
 *   consumer passed to a contract method). Has the end user (`principal`), allows `as: currentUser`.
 * - `background`: opened by the host for a callback with no user request (lifecycle, events, task
 *   runs, background contract methods). `principal` is null and user-only operations fail with
 *   `not_available`. A task run scope carries `task`.
 */
export type ScopeKind = 'request' | 'background';

/**
 * The scope part of every scoped callback. Everything the plugin needs to know about the caller is
 * plain data here. `token` is opaque authority: echo it in `kbn-sdk-scope` on host calls.
 */
export interface ScopeEnvelope {
  /** Correlation id. Not a credential; safe to log. */
  id: string;
  /** Opaque bearer string (43 base64url characters). Never log it. Valid until the scope closes. */
  token: string;
  kind: ScopeKind;
  /**
   * Epoch milliseconds. The host stops waiting for the callback and closes the scope at this time,
   * whichever comes first of: the callback returns, the end user request is aborted, the deadline.
   */
  deadline: number;
  /** The end user of a request scope, or null (background scope, unauthenticated route). */
  principal: Principal | null;
  /** Space id of the request. Request scopes only. */
  space?: string;
  /** Kibana request id, for log correlation. Request scopes only. */
  requestId?: string;
  /** Locale Kibana renders messages in, e.g. `en` or `ja-JP`. */
  locale: string;
  /** License snapshot at dispatch. Present when the plugin needs `licensing`. */
  license?: LicenseSnapshot;
  /** How to reach Elasticsearch in this scope. */
  elasticsearch: ElasticsearchAccess;
  /** The task being run. Background scopes opened for `tasks_v1_run` only. */
  task?: TaskScopeData;
}

/** Where to call back. Sent with every scoped callback; the plugin keeps no host address. */
export interface CallbackHost {
  /** Base URL of the host API, e.g. `http://127.0.0.1:43123`. */
  url: string;
  protocol: number;
  /**
   * Server UUID of the Kibana that sent the callback (`host.info.instanceId` of its init). Several
   * Kibanas may share 1 plugin process: key per-Kibana state (dev mode, log level, negotiated
   * modules) by it, never by "the last init".
   */
  instanceId: string;
}

/** The common part of every scoped callback body. */
export interface CallbackEnvelope {
  host: CallbackHost;
  scope: ScopeEnvelope;
}

/** Host descriptor: what the host serves. Returned by `host_getDescriptor` and sent in init. */
export interface HostDescriptor {
  protocol: number[];
  /** Module name to the versions served, 1 per major, newest first, e.g. `["2.0", "1.3"]`. */
  modules: Record<string, ModuleVersion[]>;
  info: HostInfo;
}

/** Body of `POST /v1/init`. Safe to send again (reconnect, another Kibana). */
export interface PluginInitRequest {
  pluginId: string;
  protocol: number;
  /** The version the host serves for each module the plugin needs. */
  modules: Record<string, ModuleVersion>;
  config: unknown;
  host: HostDescriptor;
  /** Minimum level Kibana logs for this plugin's context. */
  logLevel: LogLevel;
  /**
   * Whether this Kibana reads the process's stdout (child_process placement). When false (url
   * placement), log records only reach Kibana through `logging_v1_write`, inside a scope.
   */
  stdoutCaptured: boolean;
}

export interface PluginInitResponse {
  ok: true;
}

/** Body of `GET /v1/health`. */
export interface PluginHealthResponse {
  status: 'ok';
  pluginId: string;
  version: string;
  protocol: number;
  initialized: boolean;
}

/** Body of `POST /v1/start` and `POST /v1/stop`. The scope is a background scope. */
export type PluginLifecycleRequest = CallbackEnvelope;

export interface PluginLifecycleResponse {
  ok: true;
}

/** A host event. `type` is a value the plugin listed in `manifest.events`. */
export type SdkEvent = LicensingChangedEvent | FeatureFlagsChangedEvent;

/** Body of `POST /v1/events`. The scope is a background scope. */
export interface PluginEventsRequest extends CallbackEnvelope {
  events: SdkEvent[];
}

export interface PluginEventsResponse {
  ok: true;
}

/** Description of 1 wire operation. Used by both sides and checked against the OpenAPI docs. */
export interface OperationDescriptor {
  operationId: string;
  method: 'GET' | 'POST';
  path: string;
  /** Module and major, for module operations. */
  module?: { name: string; major: number };
  /**
   * - `none`: no credentials (only `plugin_getHealth`)
   * - `secret`: `authorization: Bearer <shared secret>` (host to plugin)
   * - `secret_and_scope`: the secret plus `kbn-sdk-scope: <scope token>` (plugin to host)
   */
  auth: 'none' | 'secret' | 'secret_and_scope';
  /**
   * The scope kind involved. Host operations: the scope the call must be made in (`any` or
   * `request`). Plugin operations: the kind of scope the envelope carries.
   */
  scope?: 'any' | ScopeKind;
}

/* eslint-disable @kbn/compat/typescript-naming-convention -- keys are OpenAPI operationIds (`<module>_v<major>_<op>`) */

/** Builds a module operation path, e.g. `/v1/elasticsearch@1/request`. Paths carry the major only. */
export function moduleOperationPath(module: string, major: number, operation: string) {
  return `/v${PROTOCOL_VERSION}/${module}@${major}/${operation}`;
}

/** Operations served by the host (plugin calls host). Source of truth: `spec/host.openapi.yaml`. */
export const HOST_OPERATIONS = {
  host_getDescriptor: {
    operationId: 'host_getDescriptor',
    method: 'GET',
    path: '/v1/host',
    auth: 'secret_and_scope',
    scope: 'any',
  },
  logging_v1_write: {
    operationId: 'logging_v1_write',
    method: 'POST',
    path: moduleOperationPath('logging', 1, 'write'),
    module: { name: 'logging', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  elasticsearch_v1_request: {
    operationId: 'elasticsearch_v1_request',
    method: 'POST',
    path: moduleOperationPath('elasticsearch', 1, 'request'),
    module: { name: 'elasticsearch', major: 1 },
    auth: 'secret_and_scope',
    // `as: currentUser` additionally needs a request scope.
    scope: 'any',
  },
  licensing_v1_getLicense: {
    operationId: 'licensing_v1_getLicense',
    method: 'POST',
    path: moduleOperationPath('licensing', 1, 'getLicense'),
    module: { name: 'licensing', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  identity_v1_getCurrentUser: {
    operationId: 'identity_v1_getCurrentUser',
    method: 'POST',
    path: moduleOperationPath('identity', 1, 'getCurrentUser'),
    module: { name: 'identity', major: 1 },
    auth: 'secret_and_scope',
    scope: 'request',
  },
  savedObjects_client_v1_get: {
    operationId: 'savedObjects_client_v1_get',
    method: 'POST',
    path: moduleOperationPath('savedObjects.client', 1, 'get'),
    module: { name: 'savedObjects.client', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  savedObjects_client_v1_bulkGet: {
    operationId: 'savedObjects_client_v1_bulkGet',
    method: 'POST',
    path: moduleOperationPath('savedObjects.client', 1, 'bulkGet'),
    module: { name: 'savedObjects.client', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  savedObjects_client_v1_create: {
    operationId: 'savedObjects_client_v1_create',
    method: 'POST',
    path: moduleOperationPath('savedObjects.client', 1, 'create'),
    module: { name: 'savedObjects.client', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  savedObjects_client_v1_bulkCreate: {
    operationId: 'savedObjects_client_v1_bulkCreate',
    method: 'POST',
    path: moduleOperationPath('savedObjects.client', 1, 'bulkCreate'),
    module: { name: 'savedObjects.client', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  savedObjects_client_v1_update: {
    operationId: 'savedObjects_client_v1_update',
    method: 'POST',
    path: moduleOperationPath('savedObjects.client', 1, 'update'),
    module: { name: 'savedObjects.client', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  savedObjects_client_v1_bulkUpdate: {
    operationId: 'savedObjects_client_v1_bulkUpdate',
    method: 'POST',
    path: moduleOperationPath('savedObjects.client', 1, 'bulkUpdate'),
    module: { name: 'savedObjects.client', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  savedObjects_client_v1_delete: {
    operationId: 'savedObjects_client_v1_delete',
    method: 'POST',
    path: moduleOperationPath('savedObjects.client', 1, 'delete'),
    module: { name: 'savedObjects.client', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  savedObjects_client_v1_bulkDelete: {
    operationId: 'savedObjects_client_v1_bulkDelete',
    method: 'POST',
    path: moduleOperationPath('savedObjects.client', 1, 'bulkDelete'),
    module: { name: 'savedObjects.client', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  savedObjects_client_v1_find: {
    operationId: 'savedObjects_client_v1_find',
    method: 'POST',
    path: moduleOperationPath('savedObjects.client', 1, 'find'),
    module: { name: 'savedObjects.client', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  savedObjects_client_v1_openPointInTime: {
    operationId: 'savedObjects_client_v1_openPointInTime',
    method: 'POST',
    path: moduleOperationPath('savedObjects.client', 1, 'openPointInTime'),
    module: { name: 'savedObjects.client', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  savedObjects_client_v1_closePointInTime: {
    operationId: 'savedObjects_client_v1_closePointInTime',
    method: 'POST',
    path: moduleOperationPath('savedObjects.client', 1, 'closePointInTime'),
    module: { name: 'savedObjects.client', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  tasks_v1_ensureScheduled: {
    operationId: 'tasks_v1_ensureScheduled',
    method: 'POST',
    path: moduleOperationPath('tasks', 1, 'ensureScheduled'),
    module: { name: 'tasks', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  tasks_v1_removeIfExists: {
    operationId: 'tasks_v1_removeIfExists',
    method: 'POST',
    path: moduleOperationPath('tasks', 1, 'removeIfExists'),
    module: { name: 'tasks', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  tasks_v1_runSoon: {
    operationId: 'tasks_v1_runSoon',
    method: 'POST',
    path: moduleOperationPath('tasks', 1, 'runSoon'),
    module: { name: 'tasks', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  telemetry_v1_reportEvent: {
    operationId: 'telemetry_v1_reportEvent',
    method: 'POST',
    path: moduleOperationPath('telemetry', 1, 'reportEvent'),
    module: { name: 'telemetry', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  featureFlags_v1_getValue: {
    operationId: 'featureFlags_v1_getValue',
    method: 'POST',
    path: moduleOperationPath('featureFlags', 1, 'getValue'),
    module: { name: 'featureFlags', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  contract_v1_emit: {
    operationId: 'contract_v1_emit',
    method: 'POST',
    path: moduleOperationPath('contract', 1, 'emit'),
    module: { name: 'contract', major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
} as const satisfies Record<string, OperationDescriptor>;

export type HostOperationId = keyof typeof HOST_OPERATIONS;

/** Request and response types of each host operation. */
export interface HostOperationTypes {
  host_getDescriptor: { request: undefined; response: HostDescriptor };
  logging_v1_write: { request: LoggingWriteRequest; response: LoggingWriteResponse };
  elasticsearch_v1_request: { request: ElasticsearchRequest; response: ElasticsearchResponse };
  licensing_v1_getLicense: {
    request: LicensingGetLicenseRequest;
    response: LicensingGetLicenseResponse;
  };
  identity_v1_getCurrentUser: {
    request: IdentityGetCurrentUserRequest;
    response: IdentityGetCurrentUserResponse;
  };
  savedObjects_client_v1_get: {
    request: SavedObjectsGetRequest;
    response: SavedObjectsOutcome<SavedObjectData>;
  };
  savedObjects_client_v1_bulkGet: {
    request: SavedObjectsBulkGetRequest;
    response: SavedObjectsOutcome<{ saved_objects: SavedObjectData[] }>;
  };
  savedObjects_client_v1_create: {
    request: SavedObjectsCreateRequest;
    response: SavedObjectsOutcome<SavedObjectData>;
  };
  savedObjects_client_v1_bulkCreate: {
    request: SavedObjectsBulkCreateRequest;
    response: SavedObjectsOutcome<{ saved_objects: SavedObjectData[] }>;
  };
  savedObjects_client_v1_update: {
    request: SavedObjectsUpdateRequest;
    response: SavedObjectsOutcome<SavedObjectData>;
  };
  savedObjects_client_v1_bulkUpdate: {
    request: SavedObjectsBulkUpdateRequest;
    response: SavedObjectsOutcome<{ saved_objects: SavedObjectData[] }>;
  };
  savedObjects_client_v1_delete: {
    request: SavedObjectsDeleteRequest;
    response: SavedObjectsOutcome<Record<string, never>>;
  };
  savedObjects_client_v1_bulkDelete: {
    request: SavedObjectsBulkDeleteRequest;
    response: SavedObjectsOutcome<{
      statuses: Array<{ id: string; type: string; success: boolean; error?: SavedObjectsError }>;
    }>;
  };
  savedObjects_client_v1_find: {
    request: SavedObjectsFindRequest;
    response: SavedObjectsOutcome<SavedObjectsFindResult>;
  };
  savedObjects_client_v1_openPointInTime: {
    request: SavedObjectsOpenPointInTimeRequest;
    response: SavedObjectsOutcome<{ id: string }>;
  };
  savedObjects_client_v1_closePointInTime: {
    request: SavedObjectsClosePointInTimeRequest;
    response: SavedObjectsOutcome<{ succeeded: boolean }>;
  };
  tasks_v1_ensureScheduled: {
    request: TasksEnsureScheduledRequest;
    response: TasksEnsureScheduledResponse;
  };
  tasks_v1_removeIfExists: { request: TasksByIdRequest; response: TasksRemoveIfExistsResponse };
  tasks_v1_runSoon: { request: TasksByIdRequest; response: TasksRunSoonResponse };
  telemetry_v1_reportEvent: {
    request: TelemetryReportEventRequest;
    response: TelemetryReportEventResponse;
  };
  featureFlags_v1_getValue: {
    request: FeatureFlagsGetValueRequest;
    response: FeatureFlagsGetValueResponse;
  };
  contract_v1_emit: { request: ContractEmitRequest; response: ContractEmitResponse };
}

/** Operations served by the plugin (host calls plugin). Source of truth: `spec/plugin.openapi.yaml`. */
export const PLUGIN_OPERATIONS = {
  plugin_getHealth: {
    operationId: 'plugin_getHealth',
    method: 'GET',
    path: '/v1/health',
    auth: 'none',
  },
  plugin_getManifest: {
    operationId: 'plugin_getManifest',
    method: 'GET',
    path: '/v1/manifest',
    auth: 'secret',
  },
  plugin_init: {
    operationId: 'plugin_init',
    method: 'POST',
    path: '/v1/init',
    auth: 'secret',
  },
  plugin_start: {
    operationId: 'plugin_start',
    method: 'POST',
    path: '/v1/start',
    auth: 'secret',
    scope: 'background',
  },
  plugin_stop: {
    operationId: 'plugin_stop',
    method: 'POST',
    path: '/v1/stop',
    auth: 'secret',
    scope: 'background',
  },
  plugin_deliverEvents: {
    operationId: 'plugin_deliverEvents',
    method: 'POST',
    path: '/v1/events',
    auth: 'secret',
    scope: 'background',
  },
  http_routes_v1_invoke: {
    operationId: 'http_routes_v1_invoke',
    method: 'POST',
    path: moduleOperationPath('http.routes', 1, 'invoke'),
    module: { name: 'http.routes', major: 1 },
    auth: 'secret',
    scope: 'request',
  },
  tasks_v1_run: {
    operationId: 'tasks_v1_run',
    method: 'POST',
    path: moduleOperationPath('tasks', 1, 'run'),
    module: { name: 'tasks', major: 1 },
    auth: 'secret',
    scope: 'background',
  },
  contract_v1_invoke: {
    operationId: 'contract_v1_invoke',
    method: 'POST',
    path: moduleOperationPath('contract', 1, 'invoke'),
    module: { name: 'contract', major: 1 },
    auth: 'secret',
    // A request scope for `scope: request` methods, a background scope otherwise.
    scope: 'any',
  },
} as const satisfies Record<string, OperationDescriptor>;

export type PluginOperationId = keyof typeof PLUGIN_OPERATIONS;

/** Request and response types of each plugin operation. */
export interface PluginOperationTypes {
  plugin_getHealth: { request: undefined; response: PluginHealthResponse };
  plugin_getManifest: { request: undefined; response: PluginManifest };
  plugin_init: { request: PluginInitRequest; response: PluginInitResponse };
  plugin_start: { request: PluginLifecycleRequest; response: PluginLifecycleResponse };
  plugin_stop: { request: PluginLifecycleRequest; response: PluginLifecycleResponse };
  plugin_deliverEvents: { request: PluginEventsRequest; response: PluginEventsResponse };
  http_routes_v1_invoke: { request: HttpRoutesInvokeRequest; response: HttpRoutesInvokeResponse };
  tasks_v1_run: { request: TasksRunRequest; response: TasksRunResponse };
  contract_v1_invoke: { request: ContractInvokeRequest; response: ContractInvokeResponse };
}
