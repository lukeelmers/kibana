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
  FeatureFlagValue,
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
  TaskInstanceData,
  TaskScopeData,
  TasksEnsureScheduledRequest,
  TasksEnsureScheduledResponse,
  TasksRunResponse,
} from '@kbn/platform-sdk';
import type { ElasticsearchClientOptions } from './elasticsearch_client';
import type { SdkSavedObjectsClient } from './saved_objects_client';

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
  /** `request` for route callbacks, `background` for lifecycle, event and task callbacks. */
  readonly kind: ScopeKind;
  /**
   * Module versions negotiated with the Kibana that opened this scope (from its init), e.g.
   * `{ "savedObjects.client": "2.0" }`. A plugin built for 2 majors of a module picks the
   * operations of the negotiated major; calling another major's operation is refused.
   */
  readonly modules: Readonly<Record<string, string>>;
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
    /**
     * elasticsearch 1.1: the user a task was scheduled for (`tasks.ensureScheduled` with
     * `credentials: 'request'`). Fails with `not_available` outside such a task run.
     */
    readonly asTaskUser: ElasticsearchClient;
    /**
     * elasticsearch 1.2: `currentUser` and `taskUser` clients with cross-project routing
     * (`projectRouting`) and/or secondary authorization (`secondaryAuth`, as core's
     * `asSecondaryAuthUser`; needs `elasticsearch.internalUser`). Needs `elasticsearch: "1.2"`.
     */
    withOptions(options: ElasticsearchClientOptions): {
      readonly asCurrentUser: ElasticsearchClient;
      readonly asTaskUser: ElasticsearchClient;
    };
  };
  /** identity: fails with `not_available` in a background scope. */
  readonly identity: { getCurrentUser(): Promise<CurrentUser | null> };
  readonly licensing: { getLicense(): Promise<LicenseSnapshot> };
  /** The task being run, in a `tasks` callback scope. */
  readonly task?: TaskScopeData;
  readonly savedObjects: {
    /** The end user's saved objects client. Request scopes only. */
    readonly asCurrentUser: SdkSavedObjectsClient;
    /** Internal repository for the plugin's own types. Needs `savedObjects.internalUser`. */
    readonly asInternalUser: SdkSavedObjectsClient;
  };
  readonly tasks: {
    ensureScheduled(task: TasksEnsureScheduledRequest): Promise<TasksEnsureScheduledResponse>;
    removeIfExists(id: string): Promise<void>;
    runSoon(id: string): Promise<void>;
  };
  readonly telemetry: {
    /** Reports 1 EBT event of a type declared in `contributes.telemetryEvents`. */
    reportEvent(eventType: string, data: Record<string, unknown>): Promise<void>;
  };
  readonly featureFlags: {
    /** Evaluates a flag declared in `contributes.featureFlags` (with its declared fallback). */
    getValue<T extends FeatureFlagValue = FeatureFlagValue>(key: string): Promise<T>;
  };
  readonly contract: {
    /** Emits an event declared in `contributes.contractEvents` to the plugin's Kibana shell. */
    emit(event: string, data: unknown): Promise<void>;
  };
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

/**
 * Runs 1 attempt of a task. Return the next state (omit to keep it) and optionally `runAt`.
 * Throwing fails the attempt; Task Manager retries up to the declared `maxAttempts`.
 */
export type TaskRunner = (
  task: TaskInstanceData,
  scope: Scope
) => Promise<TasksRunResponse | void> | TasksRunResponse | void;

/**
 * Serves 1 contract method. `args` and the result are JSON. An error with an HTTP status
 * (`statusCode`, or Boom's `output.statusCode`) reaches the shell with that status.
 */
export type ContractMethod = (args: unknown[], scope: Scope) => Promise<unknown> | unknown;

/** What `setup` returns: implementations keyed by the ids declared in the manifest. */
export interface PluginImplementation {
  routes?: Record<string, RouteImplementation | RouteHandler>;
  /** Runners keyed by the task types in `contributes.tasks`. */
  tasks?: Record<string, TaskRunner>;
  /** Methods keyed by the names in `contributes.contractMethods`. */
  contract?: Record<string, ContractMethod>;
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
