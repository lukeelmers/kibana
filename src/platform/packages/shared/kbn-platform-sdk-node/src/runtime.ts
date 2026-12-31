/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { AsyncLocalStorage } from 'async_hooks';
import {
  HOST_OPERATIONS,
  LOG_LEVELS,
  PROTOCOL_VERSION,
  PlatformSdkError,
  getCatalogEntry,
  parseModuleVersion,
  responseFactory,
  type CallbackEnvelope,
  type ContractInvokeRequest,
  type ContractInvokeResponse,
  type HostInfo,
  type LogLevel,
  type HostOperationId,
  type HostOperationTypes,
  type HttpRoutesInvokeRequest,
  type HttpRoutesInvokeResponse,
  type LogRecord,
  type PluginEventsRequest,
  type PluginEventsResponse,
  type PluginHealthResponse,
  type PluginInitRequest,
  type PluginInitResponse,
  type PluginLifecycleRequest,
  type PluginLifecycleResponse,
  type PluginManifest,
  type PluginOperationId,
  type PluginOperationTypes,
  type SdkResponse,
  type TasksRunRequest,
  type TasksRunResponse,
} from '@kbn/platform-sdk';
import { credentialsMatch } from './auth';
import type {
  LocalValidator,
  PluginDefinition,
  PluginImplementation,
  RouteImplementation,
  Scope,
} from './define_plugin';
import { ProxyElasticsearchClient, type ProxyCallContext } from './elasticsearch_client';
import type { HostTransport } from './host_transport';
import { createJsonLogger, stdoutLogSink, type JsonLogger, type LogSink } from './logger';
import { SdkSavedObjectsClient, type SavedObjectsCall } from './saved_objects_client';
import { SavedObjectsClientError } from './saved_objects_error';

/** Kibana's validation namespaces, so 400 messages match Kibana's own router. */
const VALIDATION_NAMESPACES = {
  params: 'request params',
  query: 'request query',
  body: 'request body',
} as const;

/** How many closed scope ids to remember, to answer `scope_closed` instead of "unknown scope". */
const CLOSED_SCOPE_MEMORY = 1000;

/** The longest delay setTimeout accepts. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** With `logToHost`, a scope's queued records are sent early once this many are waiting. */
const LOG_BATCH_SIZE = 50;

/**
 * With `logToHost`, records produced outside any scope wait here (oldest dropped past this) and
 * are sent with the next scope's records.
 */
const MAX_UNSCOPED_LOGS = 1000;

/** Most verbose first, as in `LOG_LEVELS`. */
const LEVEL_ORDER: LogLevel[] = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];

interface ScopeState {
  /** The Kibana that opened the scope (`host.instanceId`). */
  instanceId?: string;
  hostUrl: string;
  token: string;
  /** Epoch ms after which no host call is made for the scope. */
  deadline: number;
  controller: AbortController;
  /** Records waiting for `logging_v1_write` (only with `logToHost`). */
  logs: LogRecord[];
}

export interface PluginRuntimeOptions {
  definition: PluginDefinition<any>;
  /** Shared secret for this plugin: verified on callbacks, sent on host calls. */
  secret: string;
  transport: HostTransport;
  /** Receives records produced outside a scope, and every record unless logs go to the host. */
  logSink: LogSink;
  /**
   * Send records to the host with `logging_v1_write` (`true`), write them to `logSink` (`false`),
   * or follow `stdoutCaptured` from init (undefined, the default): records go to the host when
   * Kibana does not read the process's stdout.
   */
  logToHost?: boolean;
}

/**
 * Transport-independent plugin runtime. It authenticates callbacks, runs `setup` at the first init,
 * dispatches callbacks, and manages the plugin side of scopes. It keeps no host address: every host
 * call uses the host URL and scope token of the callback it is made for. `runPlugin` puts an HTTP
 * server in front of it; the host's in-process backend calls it directly.
 */
export class PluginRuntime {
  public readonly logger: JsonLogger;
  private readonly manifestData: PluginManifest;
  private readonly es: ProxyElasticsearchClient;
  private readonly scopes = new Map<string, ScopeState>();
  private readonly closedScopes = new Set<string>();
  private implementation?: PluginImplementation;
  private setupPromise?: Promise<void>;
  private initConfig?: { json: string };
  /** Init data per Kibana (`host.info.instanceId`): several Kibanas may share this process. */
  private readonly hosts = new Map<
    string,
    { info: HostInfo; logLevel?: LogLevel; modules: Record<string, string> }
  >();
  /**
   * Records logged outside any scope while an init from 1 Kibana runs (its setup) are kept for
   * that Kibana (`instanceId`), so they never land in another Kibana's log.
   */
  private readonly initContext = new AsyncLocalStorage<string>();
  private readonly unscopedLogsByInstance = new Map<string, LogRecord[]>();
  /** From the last init, when `logToHost` is not set explicitly. */
  private stdoutCaptured = true;
  private unscopedLogs: LogRecord[] = [];
  private droppedUnscopedLogs = 0;

  constructor(private readonly options: PluginRuntimeOptions) {
    this.manifestData = options.definition.manifest;
    this.logger = createJsonLogger({ sink: (record) => this.routeLogRecord(record) });
    this.es = new ProxyElasticsearchClient(options.transport, (scopeId) =>
      this.callContext(scopeId)
    );
  }

  public get pluginId() {
    return this.manifestData.id;
  }

  /**
   * Whether an error envelope for a callback from Kibana `instanceId` may carry a stack (that Kibana
   * runs in dev mode). Unknown instance: only if every known Kibana is in dev mode.
   */
  includeStacksFor(instanceId: unknown) {
    const host = typeof instanceId === 'string' ? this.hosts.get(instanceId) : undefined;
    if (host) return host.info.dev === true;
    const all = [...this.hosts.values()];
    return all.length > 0 && all.every((h) => h.info.dev === true);
  }

  private get logToHost() {
    return this.options.logToHost ?? !this.stdoutCaptured;
  }

  /** Number of open scopes, for tests and diagnostics. */
  public get openScopeCount() {
    return this.scopes.size;
  }

  /**
   * Checks the bearer credential of a callback. Runs before the body is read. Every failure has the
   * same message, so a caller learns nothing about why.
   */
  authenticate(credential: string | undefined) {
    if (!credentialsMatch(credential, this.options.secret)) {
      throw new PlatformSdkError('unauthorized', 'unauthorized');
    }
  }

  /** Runs 1 plugin operation. The caller has already called `authenticate` (except for health). */
  async handle<K extends PluginOperationId>(
    operationId: K,
    body: PluginOperationTypes[K]['request'],
    signal?: AbortSignal
  ): Promise<PluginOperationTypes[K]['response']> {
    switch (operationId) {
      case 'plugin_getHealth':
        return this.health() as PluginOperationTypes[K]['response'];
      case 'plugin_getManifest':
        return this.manifestData as PluginOperationTypes[K]['response'];
      case 'plugin_init':
        return (await this.init(body as PluginInitRequest)) as PluginOperationTypes[K]['response'];
      case 'plugin_start':
      case 'plugin_stop':
        return (await this.lifecycle(
          operationId === 'plugin_start' ? 'start' : 'stop',
          body as PluginLifecycleRequest,
          signal
        )) as PluginOperationTypes[K]['response'];
      case 'plugin_deliverEvents':
        return (await this.deliverEvents(
          body as PluginEventsRequest,
          signal
        )) as PluginOperationTypes[K]['response'];
      case 'http_routes_v1_invoke':
        return (await this.invokeRoute(
          body as HttpRoutesInvokeRequest,
          signal
        )) as PluginOperationTypes[K]['response'];
      case 'tasks_v1_run':
        return (await this.runTask(
          body as TasksRunRequest,
          signal
        )) as PluginOperationTypes[K]['response'];
      case 'contract_v1_invoke':
        return (await this.invokeContract(
          body as ContractInvokeRequest,
          signal
        )) as PluginOperationTypes[K]['response'];
      default:
        throw new PlatformSdkError('not_found', `unknown operation ${operationId}`);
    }
  }

  health(): PluginHealthResponse {
    return {
      status: 'ok',
      pluginId: this.manifestData.id,
      version: this.manifestData.version,
      protocol: PROTOCOL_VERSION,
      initialized: this.implementation !== undefined,
    };
  }

  /**
   * Negotiation and config delivery. Safe to repeat: every init applies its host info and log
   * level; `setup` runs once, at the first init. A repeated init must carry the same config.
   */
  async init(request: PluginInitRequest): Promise<PluginInitResponse> {
    if (request?.pluginId !== this.pluginId) {
      throw new PlatformSdkError(
        'incompatible',
        `init is for "${request?.pluginId}", not "${this.pluginId}"`
      );
    }
    if (request.protocol !== PROTOCOL_VERSION) {
      throw new PlatformSdkError('incompatible', `protocol ${request.protocol} is not supported`);
    }
    for (const [name, needed] of Object.entries(this.manifestData.needs)) {
      const offered = Object.hasOwn(request.modules ?? {}, name)
        ? request.modules[name]
        : undefined;
      if (!satisfies(offered, needed)) {
        throw new PlatformSdkError(
          'incompatible',
          `host offers ${name}@${offered ?? 'none'}, plugin needs ${name}@${needed}`
        );
      }
    }

    const configJson = stableStringify(request.config ?? {});
    if (this.initConfig && this.initConfig.json !== configJson) {
      throw new PlatformSdkError(
        'incompatible',
        'init carries a different config than the one this process was set up with; restart the process to change config'
      );
    }
    // Per Kibana: dev mode and log level are decided per callback's `host.instanceId`. The logger
    // runs at the most verbose level any Kibana asked for. An unknown level (a newer Kibana) is
    // ignored with a warning rather than refused: it only tunes logging.
    let logLevel: LogLevel | undefined = request.logLevel;
    if (logLevel !== undefined && !LOG_LEVELS.includes(logLevel)) {
      this.logger.warn(`init asks for an unknown log level "${String(logLevel)}"; ignored`);
      logLevel = undefined;
    }
    const instanceId = String(request.host?.info?.instanceId);
    this.hosts.set(instanceId, {
      info: request.host.info,
      logLevel,
      modules: { ...(request.modules ?? {}) },
    });
    const levels = [...this.hosts.values()]
      .map((h) => h.logLevel)
      .filter((level): level is LogLevel => level !== undefined);
    if (levels.length > 0) {
      this.logger.setLevel(
        LEVEL_ORDER[Math.min(...levels.map((level) => LEVEL_ORDER.indexOf(level)))]
      );
    }
    if (typeof request.stdoutCaptured === 'boolean') {
      this.stdoutCaptured = request.stdoutCaptured;
    }

    if (!this.setupPromise) {
      this.initConfig = { json: configJson };
      this.setupPromise = this.initContext
        .run(instanceId, () => this.runSetup(request))
        .catch((error) => {
          this.setupPromise = undefined;
          this.initConfig = undefined;
          throw error;
        });
    }
    await this.setupPromise;
    return { ok: true };
  }

  private async runSetup(request: PluginInitRequest) {
    const implementation = await this.options.definition.setup({
      manifest: this.manifestData,
      host: request.host.info,
      logger: this.logger,
      config: { get: () => request.config },
    });
    const { contributes } = this.manifestData;
    const declared = (contributes.routes ?? []).map((route) => route.id);
    checkImplemented('route', declared, implementation.routes);
    checkImplemented(
      'task',
      (contributes.tasks ?? []).map((task) => task.type),
      implementation.tasks
    );
    checkImplemented(
      'contract method',
      (contributes.contractMethods ?? []).map((method) => method.name),
      implementation.contract
    );
    this.implementation = implementation;
    this.logger.debug('plugin set up', { routes: declared.length });
  }

  /**
   * The implementation, for a callback whose envelope names Kibana instance `host.instanceId`.
   * `503 unavailable` until that Kibana called init on this process, even when another Kibana
   * did: a Kibana whose callback reaches a process it never initialized (a swapped or restarted
   * service) then checks the process again before using it. An envelope without an instance id
   * (an older host) is served once any init ran.
   */
  private requireImplementation(request: { host?: { instanceId?: unknown } } | undefined) {
    if (!this.implementation) {
      throw new PlatformSdkError('unavailable', 'plugin is not initialized');
    }
    const instanceId = request?.host?.instanceId;
    if (typeof instanceId === 'string' && !this.hosts.has(instanceId)) {
      throw new PlatformSdkError(
        'unavailable',
        'plugin is not initialized for this Kibana instance (init was not called from it)'
      );
    }
    return this.implementation;
  }

  private async lifecycle(
    phase: 'start' | 'stop',
    request: PluginLifecycleRequest,
    signal?: AbortSignal
  ): Promise<PluginLifecycleResponse> {
    this.requireImplementation(request);
    await this.withScope(request, 'background', signal, async (scope) => {
      await this.options.definition[phase]?.(scope);
    });
    return { ok: true };
  }

  private async deliverEvents(
    request: PluginEventsRequest,
    signal?: AbortSignal
  ): Promise<PluginEventsResponse> {
    const implementation = this.requireImplementation(request);
    const subscribed = this.manifestData.events ?? [];
    if (!Array.isArray(request?.events)) {
      throw new PlatformSdkError('bad_request', '"events" must be an array');
    }
    await this.withScope(request, 'background', signal, async (scope) => {
      for (const event of request.events) {
        if (!subscribed.includes(event?.type)) {
          throw new PlatformSdkError('bad_request', `not subscribed to event "${event?.type}"`);
        }
        await implementation.onEvent?.(event, scope);
      }
    });
    return { ok: true };
  }

  private async invokeRoute(
    request: HttpRoutesInvokeRequest,
    signal?: AbortSignal
  ): Promise<HttpRoutesInvokeResponse> {
    const implementation = this.requireImplementation(request);
    const route = Object.hasOwn(implementation.routes ?? {}, request?.routeId)
      ? implementation.routes![request.routeId]
      : undefined;
    if (!route) {
      throw new PlatformSdkError('not_found', `unknown route id "${request?.routeId}"`);
    }
    if (request.scope?.elasticsearch?.mode !== 'proxy') {
      throw new PlatformSdkError('not_available', 'elasticsearch direct mode is not implemented');
    }
    const { handler, validate } = normalizeRoute(route);

    return this.withScope(request, 'request', signal, async (scope) => {
      let { params, query, body } = request.request;
      try {
        params = runValidator(validate?.params, params, VALIDATION_NAMESPACES.params);
        query = runValidator(validate?.query, query, VALIDATION_NAMESPACES.query);
        body = runValidator(validate?.body, body, VALIDATION_NAMESPACES.body);
      } catch (error) {
        return { response: responseFactory.badRequest({ body: { message: error.message } }) };
      }
      const response: SdkResponse = await handler(
        { ...request.request, params, query, body },
        scope,
        responseFactory
      );
      return { response };
    });
  }

  private async runTask(request: TasksRunRequest, signal?: AbortSignal): Promise<TasksRunResponse> {
    const implementation = this.requireImplementation(request);
    const type = request?.task?.type;
    const runner = Object.hasOwn(implementation.tasks ?? {}, type)
      ? implementation.tasks![type]
      : undefined;
    if (!runner) {
      throw new PlatformSdkError('bad_request', `unknown task type "${type}"`);
    }
    if (request.scope?.task?.type !== type || request.scope.task.id !== request.task.id) {
      throw new PlatformSdkError('bad_request', 'the scope was not opened for this task');
    }
    return this.withScope(request, 'background', signal, async (scope) => {
      const result = (await runner(request.task, scope)) ?? {};
      return {
        ...(result.state !== undefined ? { state: result.state } : {}),
        ...(result.runAt !== undefined ? { runAt: result.runAt } : {}),
        ...(result.stateSchemaVersion !== undefined
          ? { stateSchemaVersion: result.stateSchemaVersion }
          : {}),
      };
    });
  }

  private async invokeContract(
    request: ContractInvokeRequest,
    signal?: AbortSignal
  ): Promise<ContractInvokeResponse> {
    const implementation = this.requireImplementation(request);
    const name = request?.method;
    const declaration = (this.manifestData.contributes.contractMethods ?? []).find(
      (method) => method.name === name
    );
    const method =
      declaration && Object.hasOwn(implementation.contract ?? {}, name)
        ? implementation.contract![name]
        : undefined;
    if (!declaration || !method) {
      throw new PlatformSdkError('bad_request', `unknown contract method "${name}"`);
    }
    if (!Array.isArray(request.args)) {
      throw new PlatformSdkError('bad_request', '"args" must be an array');
    }
    return this.withScope(request, declaration.scope, signal, async (scope) => {
      try {
        return { result: await method(request.args, scope) };
      } catch (error) {
        throw toContractError(error);
      }
    });
  }

  /**
   * Opens the plugin side of the envelope's scope for the duration of `fn`. The scope's signal aborts
   * on the caller's signal (the host closed the connection) and at the deadline; a callback that
   * finishes after its deadline fails with `timeout`. Before returning,
   * queued log records are sent while the host still has the scope open.
   */
  private async withScope<T>(
    envelope: CallbackEnvelope,
    kind: 'request' | 'background',
    signal: AbortSignal | undefined,
    fn: (scope: Scope) => Promise<T>
  ): Promise<T> {
    const { host, scope: data } = envelope ?? ({} as CallbackEnvelope);
    if (
      typeof host?.url !== 'string' ||
      typeof data?.id !== 'string' ||
      typeof data.token !== 'string' ||
      data.kind !== kind ||
      !Number.isFinite(data.deadline)
    ) {
      throw new PlatformSdkError('bad_request', `the callback needs a ${kind} scope envelope`);
    }
    if (this.scopes.has(data.id)) {
      throw new PlatformSdkError('bad_request', `scope ${data.id} is already open`);
    }
    // A deadline already past: Kibana has stopped waiting, so nothing runs (no handler, no host
    // call). Checked before the scope opens, as the spec requires.
    if (data.deadline <= Date.now()) {
      throw new PlatformSdkError('timeout', `scope ${data.id} passed its deadline`);
    }

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let pastDeadline = false;
    const deadlineTimer = setTimeout(
      () => {
        pastDeadline = true;
        controller.abort();
      },
      // setTimeout overflows above 2^31-1 ms (Node warns and fires after 1 ms).
      Math.min(MAX_TIMER_MS, Math.max(0, data.deadline - Date.now()))
    );
    const state: ScopeState = {
      instanceId: typeof host.instanceId === 'string' ? host.instanceId : undefined,
      hostUrl: host.url,
      token: data.token,
      deadline: data.deadline,
      controller,
      logs: [],
    };
    this.scopes.set(data.id, state);
    const soCall: SavedObjectsCall = (operationId, body) =>
      this.callHost(operationId, body, data.id);

    const negotiated = this.hosts.get(String(host.instanceId))?.modules ?? {};
    const scope: Scope = {
      id: data.id,
      kind: data.kind,
      modules: negotiated,
      signal: controller.signal,
      deadline: data.deadline,
      principal: data.principal ?? null,
      ...(data.space !== undefined ? { space: data.space } : {}),
      ...(data.requestId !== undefined ? { requestId: data.requestId } : {}),
      locale: data.locale,
      ...(data.license !== undefined ? { license: data.license } : {}),
      ...(data.task !== undefined ? { task: data.task } : {}),
      logger: this.logger.withScope(data.id),
      elasticsearch: {
        access: data.elasticsearch,
        asCurrentUser: this.es.forScope('currentUser', data.id),
        asInternalUser: this.es.forScope('internalUser', data.id),
        asTaskUser: this.es.forScope('taskUser', data.id),
        withOptions: (options) => ({
          asCurrentUser: this.es.forScope('currentUser', data.id, options),
          asTaskUser: this.es.forScope('taskUser', data.id, options),
        }),
      },
      identity: {
        getCurrentUser: async () =>
          (await this.callHost('identity_v1_getCurrentUser', {}, data.id)).user,
      },
      licensing: {
        getLicense: async () =>
          data.license ?? (await this.callHost('licensing_v1_getLicense', {}, data.id)).license,
      },
      savedObjects: {
        asCurrentUser: new SdkSavedObjectsClient('currentUser', soCall),
        asInternalUser: new SdkSavedObjectsClient('internalUser', soCall),
      },
      tasks: {
        ensureScheduled: (task) => this.callHost('tasks_v1_ensureScheduled', task, data.id),
        removeIfExists: async (id) => {
          await this.callHost('tasks_v1_removeIfExists', { id }, data.id);
        },
        runSoon: async (id) => {
          await this.callHost('tasks_v1_runSoon', { id }, data.id);
        },
      },
      telemetry: {
        reportEvent: async (eventType, eventData) => {
          await this.callHost('telemetry_v1_reportEvent', { eventType, data: eventData }, data.id);
        },
      },
      featureFlags: {
        getValue: async <V>(key: string) =>
          (await this.callHost('featureFlags_v1_getValue', { key }, data.id)).value as V,
      },
      contract: {
        emit: async (event, eventData) => {
          await this.callHost('contract_v1_emit', { event, data: eventData }, data.id);
        },
      },
    };

    // Kibana stops waiting at the deadline: whatever the callback does after it, report a timeout.
    const timeout = () => new PlatformSdkError('timeout', `scope ${data.id} passed its deadline`);
    try {
      const result = await fn(scope);
      if (pastDeadline) throw timeout();
      return result;
    } catch (error) {
      if (pastDeadline) throw timeout();
      // `unavailable` from a plugin means "not initialized" and makes Kibana reconnect; a failed
      // host call that escapes a handler is a handler failure.
      if (error instanceof PlatformSdkError && error.code === 'unavailable') {
        throw new PlatformSdkError('internal_error', `a host call failed: ${error.message}`, {
          details: { cause: 'unavailable' },
        });
      }
      throw error;
    } finally {
      clearTimeout(deadlineTimer);
      signal?.removeEventListener('abort', onAbort);
      await this.flushLogs(state);
      this.closeScope(data.id);
    }
  }

  /** Marks the scope closed and aborts in-flight host calls made for it. */
  private closeScope(scopeId: string) {
    const state = this.scopes.get(scopeId);
    if (!state) return;
    this.scopes.delete(scopeId);
    state.controller.abort();
    this.closedScopes.add(scopeId);
    if (this.closedScopes.size > CLOSED_SCOPE_MEMORY) {
      const oldest = this.closedScopes.values().next().value;
      if (oldest !== undefined) this.closedScopes.delete(oldest);
    }
  }

  private callContext(scopeId: string): ProxyCallContext {
    const state = this.scopes.get(scopeId);
    if (!state) {
      throw new PlatformSdkError(
        'scope_closed',
        this.closedScopes.has(scopeId)
          ? `scope ${scopeId} is closed; it cannot be used after the callback returned`
          : `scope ${scopeId} is unknown`
      );
    }
    // Checked before every host call: the deadline timer may not have fired yet.
    if (Date.now() >= state.deadline) {
      state.controller.abort();
      throw new PlatformSdkError('timeout', `scope ${scopeId} passed its deadline`);
    }
    return { hostUrl: state.hostUrl, scopeToken: state.token, signal: state.controller.signal };
  }

  private async callHost<K extends HostOperationId>(
    operationId: K,
    body: HostOperationTypes[K]['request'],
    scopeId: string
  ): Promise<HostOperationTypes[K]['response']> {
    const operation = HOST_OPERATIONS[operationId];
    if ('module' in operation) {
      const { name, major } = operation.module;
      const listed = Object.hasOwn(this.manifestData.needs, name);
      if (!getCatalogEntry(name)?.implicit && !listed) {
        throw new PlatformSdkError(
          'forbidden',
          `module "${name}" is not listed in the manifest "needs"`
        );
      }
      // The operation's major must be the 1 negotiated with the Kibana that opened the scope (a
      // plugin serving 2 majors picks the operation from `scope.modules`).
      const instanceId = this.scopes.get(scopeId)?.instanceId;
      const negotiated = listed
        ? (this.hosts.get(String(instanceId))?.modules[name] ?? this.manifestData.needs[name])
        : '1.0';
      if (parseModuleVersion(negotiated)?.major !== major) {
        throw new PlatformSdkError(
          'forbidden',
          `${operationId} is ${name}@${major}; this Kibana negotiated ${name}@${negotiated}`
        );
      }
    }
    return this.options.transport.call(operationId, body, this.callContext(scopeId));
  }

  /**
   * When logs go to the host: records produced in an open scope are queued on it and sent before
   * the callback returns; records produced outside any scope (startup, timers) wait in a bounded
   * queue and go with the next scope's records. Otherwise every record goes to the sink (stdout).
   */
  private routeLogRecord(record: LogRecord) {
    if (!this.logToHost) {
      this.options.logSink(record);
      return;
    }
    const state = record.scopeId !== undefined ? this.scopes.get(record.scopeId) : undefined;
    if (!state) {
      // Logged during an init (setup): kept for that Kibana. Otherwise for the next scope.
      const instanceId = this.initContext.getStore();
      const queue = instanceId !== undefined ? this.instanceQueue(instanceId) : this.unscopedLogs;
      queue.push(record);
      if (queue.length > MAX_UNSCOPED_LOGS) {
        queue.shift();
        this.droppedUnscopedLogs++;
      }
      return;
    }
    state.logs.push(record);
    if (state.logs.length >= LOG_BATCH_SIZE) {
      void this.flushLogs(state);
    }
  }

  private instanceQueue(instanceId: string) {
    let queue = this.unscopedLogsByInstance.get(instanceId);
    if (!queue) {
      queue = [];
      this.unscopedLogsByInstance.set(instanceId, queue);
    }
    return queue;
  }

  private async flushLogs(state: ScopeState) {
    const own =
      state.instanceId !== undefined
        ? this.unscopedLogsByInstance.get(state.instanceId)
        : undefined;
    if (this.logToHost && own && own.length > 0) {
      state.logs = [...own, ...state.logs];
      this.unscopedLogsByInstance.delete(state.instanceId!);
    }
    if (this.logToHost && this.unscopedLogs.length > 0) {
      const dropped = this.droppedUnscopedLogs;
      state.logs = [
        ...(dropped > 0
          ? [
              {
                '@timestamp': new Date().toISOString(),
                level: 'warn' as const,
                message: `${dropped} log records produced outside a scope were dropped`,
              },
            ]
          : []),
        ...this.unscopedLogs,
        ...state.logs,
      ];
      this.unscopedLogs = [];
      this.droppedUnscopedLogs = 0;
    }
    if (state.logs.length === 0) return;
    const records = state.logs;
    state.logs = [];
    try {
      await this.options.transport.call(
        'logging_v1_write',
        { records },
        { hostUrl: state.hostUrl, scopeToken: state.token }
      );
    } catch (error) {
      // The host did not take them: keep them on stdout rather than losing them.
      for (const record of records) stdoutLogSink(record);
      stdoutLogSink({
        '@timestamp': new Date().toISOString(),
        level: 'warn',
        message: `could not send ${records.length} log records to the host: ${error.message}`,
      });
    }
  }
}

/** `offered` satisfies `needed` when the majors are equal and the offered minor is not lower. */
function satisfies(offered: string | undefined, needed: string) {
  const have = parseModuleVersion(offered);
  const want = parseModuleVersion(needed);
  return (
    have !== undefined &&
    want !== undefined &&
    have.major === want.major &&
    have.minor >= want.minor
  );
}

/** JSON with sorted object keys, to compare configs regardless of key order. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`
      );
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Every declared id has an implementation, and nothing undeclared is implemented. */
function checkImplemented(kind: string, declared: string[], implemented?: Record<string, unknown>) {
  const ids = Object.keys(implemented ?? {});
  const missing = declared.filter((id) => !ids.includes(id));
  const extra = ids.filter((id) => !declared.includes(id));
  if (missing.length > 0 || extra.length > 0) {
    throw new PlatformSdkError(
      'internal_error',
      `${kind} implementations do not match the manifest (missing: [${missing.join(', ')}], ` +
        `not declared: [${extra.join(', ')}])`
    );
  }
}

/**
 * A contract method failed. SDK errors pass through. An error with an HTTP status (Boom's
 * `output.statusCode`, or `statusCode`) keeps it in `details.status`, so the shell can rethrow it
 * with the same status and message; anything else is an `internal_error`.
 */
function toContractError(error: any): PlatformSdkError {
  if (error instanceof PlatformSdkError) return error;
  const status = error?.output?.statusCode ?? error?.statusCode;
  const message = error instanceof Error ? error.message : String(error);
  if (Number.isInteger(status) && status >= 400 && status <= 599) {
    return new PlatformSdkError('internal_error', message, {
      details: {
        status,
        ...(typeof error?.code === 'string' ? { code: error.code } : {}),
        // A saved objects error names its object, so the shell can rebuild core's decorated error.
        ...(error instanceof SavedObjectsClientError && error.object
          ? {
              object: {
                type: error.object.type,
                ...(error.object.id ? { id: error.object.id } : {}),
              },
            }
          : {}),
      },
    });
  }
  return new PlatformSdkError('internal_error', message);
}

function normalizeRoute(route: RouteImplementation | RouteImplementation['handler']) {
  return typeof route === 'function' ? { handler: route, validate: undefined } : route;
}

function runValidator<T>(validator: LocalValidator<T> | undefined, value: T, namespace: string) {
  return validator ? validator.validate(value, {}, namespace) : value;
}
