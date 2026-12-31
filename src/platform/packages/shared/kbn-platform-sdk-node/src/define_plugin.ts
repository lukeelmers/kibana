/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { Client } from '@elastic/elasticsearch';
import type {
  ConfigModule,
  CurrentUser,
  ElasticsearchAccess,
  HostInfo,
  LicenseSnapshot,
  Logger,
  PluginManifest,
  Principal,
  ResponseFactory,
  ScopeKind,
  SdkEvent,
  SdkRequest,
  SdkResponse,
} from '@kbn/platform-sdk';

/**
 * The TypeScript authoring API. These objects live inside the plugin process; none of them cross
 * the boundary. The runtime builds them on top of the wire operations in `@kbn/platform-sdk`.
 */

/**
 * The typed Elasticsearch client the TypeScript binding exposes. It is the official JS client minus
 * the members that manage connections, which the host owns.
 */
export type ElasticsearchClient = Omit<
  Client,
  'connectionPool' | 'serializer' | 'extend' | 'close' | 'diagnostic' | 'child'
>;

/**
 * Handed to `setup`. Setup runs before any scope exists, so it holds no authority: it cannot call
 * the host. Use it to read config and build route implementations.
 */
export interface PluginSetupSdk<TConfig = unknown> {
  readonly manifest: PluginManifest;
  /** Facts about the host that sent the first init. */
  readonly host: HostInfo;
  /** logging (implicit) */
  readonly logger: Logger;
  /** config (implicit) */
  readonly config: ConfigModule<TConfig>;
}

/**
 * Access to the platform for the duration of 1 callback, in the spirit of remotable's `RemoteScope`.
 * Calls made after the callback returned fail with `scope_closed`, and in-flight calls are aborted.
 */
export interface Scope {
  /** Correlation id of the scope (not a credential). */
  readonly id: string;
  /** `request` for route callbacks, `background` for lifecycle and event callbacks. */
  readonly kind: ScopeKind;
  /** Aborts when the end user request is aborted, the deadline passes, or the scope closes. */
  readonly signal: AbortSignal;
  /** Epoch milliseconds after which the host has given up on this callback. */
  readonly deadline: number;
  /** End user of a request scope; `null` for background scopes and unauthenticated routes. */
  readonly principal: Principal | null;
  /** Space id. Request scopes only. */
  readonly space?: string;
  /** Kibana request id, for log correlation. Request scopes only. */
  readonly requestId?: string;
  /** Locale Kibana renders messages in. */
  readonly locale: string;
  /** License snapshot at dispatch; present when the plugin needs `licensing`. */
  readonly license?: LicenseSnapshot;
  /** Logger whose records carry this scope's id. */
  readonly logger: Logger;
  readonly elasticsearch: {
    readonly access: ElasticsearchAccess;
    /** Fails with `not_available` in a background scope. */
    readonly asCurrentUser: ElasticsearchClient;
    /** Needs the `elasticsearch.internalUser` permission in the manifest. */
    readonly asInternalUser: ElasticsearchClient;
  };
  /** identity: fails with `not_available` in a background scope. */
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
  scope: Scope,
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
  /** Receives the events listed in `manifest.events`, each in a background scope. */
  onEvent?(event: SdkEvent, scope: Scope): Promise<void> | void;
}

export interface PluginDefinition<TConfig = unknown> {
  manifest: PluginManifest;
  /** Runs once per process, at the first init, after the host delivered config. No host calls. */
  setup(sdk: PluginSetupSdk<TConfig>): PluginImplementation | Promise<PluginImplementation>;
  /** Runs in a background scope each time a host has initialized the plugin. Must be idempotent. */
  start?(scope: Scope): Promise<void> | void;
  /** Runs in a background scope when a host stops using the plugin. */
  stop?(scope: Scope): Promise<void> | void;
}

/** Identity function that gives type inference for a plugin definition. */
export function definePlugin<TConfig = unknown>(
  definition: PluginDefinition<TConfig>
): PluginDefinition<TConfig> {
  return definition;
}
