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
  ElasticsearchRequest,
  ElasticsearchResponse,
} from './modules/elasticsearch';
import type { HttpRoutesInvokeRequest, HttpRoutesInvokeResponse } from './modules/http_routes';
import type {
  IdentityGetCurrentUserRequest,
  IdentityGetCurrentUserResponse,
  Principal,
} from './modules/identity';
import type { LicensingGetLicenseRequest, LicensingGetLicenseResponse } from './modules/licensing';
import type { LogLevel, LoggingWriteRequest, LoggingWriteResponse } from './modules/logging';
import type { PluginManifest } from './manifest';

/** The wire protocol version. Bumped only for changes to framing, auth or scope semantics. */
export const PROTOCOL_VERSION = 1 as const;

/**
 * Environment variables a host sets for a plugin process it spawns. A service started
 * independently (url placement) sets them itself; `KBN_SDK_HOST_URL` is also sent in `plugin_init`.
 */
export const SDK_ENV = {
  /** Shared secret for this plugin (base64url, at least 32 bytes of entropy). */
  secret: 'KBN_SDK_SECRET',
  /** Base URL of the host API, e.g. `http://127.0.0.1:43123`. */
  hostUrl: 'KBN_SDK_HOST_URL',
  /** Interface the plugin listens on. Defaults to `127.0.0.1`. */
  listenHost: 'KBN_SDK_LISTEN_HOST',
  /** Port the plugin listens on. Defaults to 0 (ephemeral). */
  listenPort: 'KBN_SDK_LISTEN_PORT',
  /** `stdin`: exit when stdin closes (the parent died). Set by hosts that spawn the process. */
  parentWatch: 'KBN_SDK_PARENT_WATCH',
  /** `stdout` (default) or `host`: where log records go. */
  logTransport: 'KBN_SDK_LOG_TRANSPORT',
} as const;

/**
 * The readiness line a spawned plugin process prints on stdout once it listens.
 * Every other stdout line is a log record with `type: "log"`.
 */
export interface ReadyLine {
  type: 'ready';
  pluginId: string;
  protocol: number;
  port: number;
}

/**
 * Claims of the compact token (JWS, HS256, signed with the plugin's shared secret) carried in
 * `Authorization: Bearer <token>` on every authenticated call in both directions.
 * Scope tokens are minted by the host per callback. Plugin tokens (no `scopeId`) authenticate
 * unscoped calls and are minted by whichever side makes the call.
 */
export interface SdkTokenClaims {
  pluginId: string;
  scopeId?: string;
  principal?: Principal | null;
  /** Space id of the request, when known. */
  space?: string;
  /** Kibana request id, for log correlation. */
  requestId?: string;
  /** Issued at, epoch seconds. */
  iat: number;
  /** Expiry, epoch seconds. */
  exp: number;
}

/** Host descriptor: what the host serves. Returned by `host_getDescriptor` and sent in init. */
export interface HostDescriptor {
  protocol: number[];
  /** Module name to the majors the host serves, newest first. */
  modules: Record<string, number[]>;
  info: HostInfo;
}

/** Body of `POST /v1/init`. */
export interface PluginInitRequest {
  pluginId: string;
  protocol: number;
  /** The majors the host will use for each module the plugin needs. */
  modules: Record<string, number>;
  config: unknown;
  host: HostDescriptor & { url: string };
  logLevel?: LogLevel;
}

export interface PluginInitResponse {
  ok: true;
}

/** Body of `GET /v1/health`. */
export interface PluginHealthResponse {
  status: 'ok' | 'starting';
  pluginId: string;
  version: string;
  protocol: number;
  initialized: boolean;
}

/** Description of 1 wire operation. Used by both sides and checked against the OpenAPI docs. */
export interface OperationDescriptor {
  operationId: string;
  method: 'GET' | 'POST';
  path: string;
  /** Module and major, for module operations. */
  module?: { name: string; major: number };
  /** Token requirement: `scope` (scope token), `plugin` (any valid token), or `none`. */
  auth: 'scope' | 'plugin' | 'scope_or_plugin' | 'none';
}

/* eslint-disable @kbn/compat/typescript-naming-convention -- keys are OpenAPI operationIds (`<module>_v<major>_<op>`) */

/** Builds a module operation path, e.g. `/v1/elasticsearch@1/request`. */
export function moduleOperationPath(module: string, major: number, operation: string) {
  return `/v${PROTOCOL_VERSION}/${module}@${major}/${operation}`;
}

/** Operations served by the host (plugin calls host). Source of truth: `spec/host.openapi.yaml`. */
export const HOST_OPERATIONS = {
  host_getDescriptor: {
    operationId: 'host_getDescriptor',
    method: 'GET',
    path: '/v1/host',
    auth: 'plugin',
  },
  logging_v1_write: {
    operationId: 'logging_v1_write',
    method: 'POST',
    path: moduleOperationPath('logging', 1, 'write'),
    module: { name: 'logging', major: 1 },
    auth: 'scope_or_plugin',
  },
  elasticsearch_v1_request: {
    operationId: 'elasticsearch_v1_request',
    method: 'POST',
    path: moduleOperationPath('elasticsearch', 1, 'request'),
    module: { name: 'elasticsearch', major: 1 },
    auth: 'scope_or_plugin',
  },
  licensing_v1_getLicense: {
    operationId: 'licensing_v1_getLicense',
    method: 'POST',
    path: moduleOperationPath('licensing', 1, 'getLicense'),
    module: { name: 'licensing', major: 1 },
    auth: 'scope_or_plugin',
  },
  identity_v1_getCurrentUser: {
    operationId: 'identity_v1_getCurrentUser',
    method: 'POST',
    path: moduleOperationPath('identity', 1, 'getCurrentUser'),
    module: { name: 'identity', major: 1 },
    auth: 'scope',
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
    auth: 'none',
  },
  plugin_init: {
    operationId: 'plugin_init',
    method: 'POST',
    path: '/v1/init',
    auth: 'plugin',
  },
  http_routes_v1_invoke: {
    operationId: 'http_routes_v1_invoke',
    method: 'POST',
    path: moduleOperationPath('http.routes', 1, 'invoke'),
    module: { name: 'http.routes', major: 1 },
    auth: 'scope',
  },
} as const satisfies Record<string, OperationDescriptor>;

export type PluginOperationId = keyof typeof PLUGIN_OPERATIONS;

/** Request and response types of each plugin operation. */
export interface PluginOperationTypes {
  plugin_getHealth: { request: undefined; response: PluginHealthResponse };
  plugin_getManifest: { request: undefined; response: PluginManifest };
  plugin_init: { request: PluginInitRequest; response: PluginInitResponse };
  http_routes_v1_invoke: { request: HttpRoutesInvokeRequest; response: HttpRoutesInvokeResponse };
}
