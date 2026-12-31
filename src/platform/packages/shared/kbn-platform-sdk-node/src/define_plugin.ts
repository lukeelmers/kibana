/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { PluginManifest } from './manifest';
import type { ConfigModule, HostInfo } from './modules/config';
import type { ElasticsearchAccess, ElasticsearchClient } from './modules/elasticsearch';
import type {
  ResponseFactory,
  SdkRequest,
  SdkResponse,
} from './modules/http_routes';
import type { CurrentUser, Principal } from './modules/identity';
import type { LicenseSnapshot } from './modules/licensing';
import type { Logger } from './modules/logging';

/**
 * The TypeScript authoring API. These objects live inside the plugin process; none of them cross
 * the boundary. The runtime (`@kbn/platform-sdk-node`, or the host's in-process backend) builds them
 * on top of the wire operations.
 */

/** Unscoped SDK handed to `setup`. */
export interface PluginSdk<TConfig = unknown> {
  readonly manifest: PluginManifest;
  /** Facts about the host the plugin runs against. */
  readonly host: HostInfo;
  /** logging@1 */
  readonly logger: Logger;
  /** config@1 */
  readonly config: ConfigModule<TConfig>;
  /** licensing@1, unscoped host call. */
  readonly licensing: { getLicense(): Promise<LicenseSnapshot> };
  /** elasticsearch@1 as the internal user. */
  readonly elasticsearch: { readonly asInternalUser: ElasticsearchClient };
}

/**
 * Request-scoped access, in the spirit of remotable's `RemoteScope`. The scope is valid until the
 * handler returns. Calls made after that fail with `scope_closed`, and in-flight calls are aborted.
 */
export interface RequestScope {
  readonly id: string;
  /** Aborts when the Kibana request is aborted or the scope closes. */
  readonly signal: AbortSignal;
  /** Kibana request id, for log correlation. */
  readonly requestId?: string;
  /** Space id of the request, when known. */
  readonly space?: string;
  /** Minimal identity from the signed scope token; `null` for unauthenticated requests. */
  readonly principal: Principal | null;
  /** License snapshot at dispatch; present when the plugin needs `licensing`. */
  readonly license?: LicenseSnapshot;
  readonly logger: Logger;
  readonly elasticsearch: {
    readonly access: ElasticsearchAccess;
    readonly asCurrentUser: ElasticsearchClient;
    readonly asInternalUser: ElasticsearchClient;
  };
  readonly identity: { getCurrentUser(): Promise<CurrentUser | null> };
  readonly licensing: { getLicense(): Promise<LicenseSnapshot> };
}

/**
 * Anything with a `validate(value, context, namespace)` method that returns the validated value or
 * throws an `Error` whose message describes the problem. `@kbn/config-schema` types satisfy this, so
 * ported plugins keep their schemas and their exact 400 messages. Validation runs in the plugin.
 */
export interface LocalValidator<T = unknown> {
  validate(value: unknown, context?: Record<string, unknown>, namespace?: string): T;
}

export type RouteHandler<P = any, Q = any, B = any> = (
  request: SdkRequest & { params: P; query: Q; body: B },
  scope: RequestScope,
  response: ResponseFactory
) => Promise<SdkResponse>;

export interface RouteImplementation<P = any, Q = any, B = any> {
  validate?: {
    params?: LocalValidator<P>;
    query?: LocalValidator<Q>;
    body?: LocalValidator<B>;
  };
  handler: RouteHandler<P, Q, B>;
}

/** What `setup` returns: implementations keyed by the ids declared in the manifest. */
export interface PluginImplementation {
  routes?: Record<string, RouteImplementation | RouteHandler>;
}

export interface PluginDefinition<TConfig = unknown> {
  manifest: PluginManifest;
  /** Runs once in the plugin process, after the host delivered config. */
  setup(sdk: PluginSdk<TConfig>): PluginImplementation | Promise<PluginImplementation>;
}

/** Identity function that gives type inference for a plugin definition. */
export function definePlugin<TConfig = unknown>(
  definition: PluginDefinition<TConfig>
): PluginDefinition<TConfig> {
  return definition;
}
