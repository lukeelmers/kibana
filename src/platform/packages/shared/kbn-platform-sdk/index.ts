/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

export {
  MODULE_CATALOG,
  SDK_EVENT_TYPES,
  SDK_PERMISSIONS,
  createRemoteToken,
  getCatalogEntry,
  ownerOf,
  type CatalogEntry,
  type ModuleDisposition,
  type ModuleStatus,
  type RemoteToken,
} from './src/catalog';

export {
  MODULE_VERSION_PATTERN,
  formatModuleRef,
  parseModuleVersion,
  type ModuleVersion,
  type ParsedModuleVersion,
} from './src/versions';

export {
  PlatformSdkError,
  SDK_ERROR_CODES,
  SDK_ERROR_STATUS,
  fromErrorEnvelope,
  isErrorEnvelope,
  toErrorEnvelope,
  type SdkErrorBody,
  type SdkErrorCode,
  type SdkErrorEnvelope,
} from './src/errors';

export { validateManifest, type PluginContributions, type PluginManifest } from './src/manifest';

export { assertJsonSerializable, jsonRoundTrip } from './src/serialization';

export { negotiate, type NegotiationResult } from './src/negotiate';

export {
  HOST_OPERATIONS,
  PLUGIN_OPERATIONS,
  PROTOCOL_VERSION,
  SDK_ENV,
  SDK_HEADERS,
  moduleOperationPath,
  type CallbackEnvelope,
  type CallbackHost,
  type HostDescriptor,
  type HostOperationId,
  type HostOperationTypes,
  type OperationDescriptor,
  type PluginEventsRequest,
  type PluginEventsResponse,
  type PluginHealthResponse,
  type PluginInitRequest,
  type PluginInitResponse,
  type PluginLifecycleRequest,
  type PluginLifecycleResponse,
  type PluginOperationId,
  type PluginOperationTypes,
  type ReadyLine,
  type ScopeEnvelope,
  type ScopeKind,
  type SdkEvent,
} from './src/protocol';

export { LOG_LEVELS, type LogLevel, type LogRecord, type Logger } from './src/modules/logging';
export type { LoggingWriteRequest, LoggingWriteResponse } from './src/modules/logging';
export type { ConfigModule, HostInfo } from './src/modules/config';
export {
  ALLOWED_RESPONSE_HEADERS,
  FORWARDED_REQUEST_HEADERS,
  responseFactory,
  type HttpRoutesInvokeRequest,
  type HttpRoutesInvokeResponse,
  type JsonSchema,
  type Privilege,
  type PrivilegeSet,
  type ResponseFactory,
  type RouteAccess,
  type RouteDeclaration,
  type RouteMethod,
  type RouteSecurity,
  type SdkErrorResponseBody,
  type SdkRequest,
  type SdkResponse,
} from './src/modules/http_routes';
export {
  ELASTICSEARCH_METHODS,
  ELASTICSEARCH_RESPONSE_HEADERS,
  type ElasticsearchAccess,
  type ElasticsearchModule,
  type ElasticsearchPrincipal,
  type ElasticsearchRequest,
  type ElasticsearchResponse,
} from './src/modules/elasticsearch';
export {
  LICENSE_TYPES,
  isLicenseAtLeast,
  type LicenseSnapshot,
  type LicenseStatus,
  type LicenseType,
  type LicensingChangedEvent,
  type LicensingGetLicenseRequest,
  type LicensingGetLicenseResponse,
  type LicensingModule,
} from './src/modules/licensing';
export type {
  CurrentUser,
  IdentityGetCurrentUserRequest,
  IdentityGetCurrentUserResponse,
  IdentityModule,
  Principal,
} from './src/modules/identity';
