/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import {
  HOST_OPERATIONS,
  PROTOCOL_VERSION,
  PlatformSdkError,
  responseFactory,
  type HostInfo,
  type HostOperationId,
  type HostOperationTypes,
  type HttpRoutesInvokeRequest,
  type HttpRoutesInvokeResponse,
  type LocalValidator,
  type PluginDefinition,
  type PluginHealthResponse,
  type PluginImplementation,
  type PluginInitRequest,
  type PluginInitResponse,
  type PluginManifest,
  type PluginSdk,
  type RequestScope,
  type RouteImplementation,
  type SdkResponse,
} from '@kbn/platform-sdk';
import { ProxyElasticsearchClient, type ProxyCallContext } from './elasticsearch_client';
import type { HostTransport } from './host_transport';
import { createJsonLogger, type JsonLogger, type LogSink } from './logger';
import { signToken, verifyToken } from './token';

/** Kibana's validation namespaces, so 400 messages match Kibana's own router. */
const VALIDATION_NAMESPACES = {
  params: 'request params',
  query: 'request query',
  body: 'request body',
} as const;

/** How many closed scope ids to remember, to answer `scope_closed` instead of "unknown scope". */
const CLOSED_SCOPE_MEMORY = 1000;

interface ScopeState {
  token: string;
  controller: AbortController;
}

export interface PluginRuntimeOptions {
  definition: PluginDefinition<any>;
  /** Shared secret for this plugin, used to verify incoming tokens and sign plugin tokens. */
  secret: string;
  transport: HostTransport;
  logSink: LogSink;
  /** Called with `host.url` from `plugin_init`, e.g. to point an HTTP transport at the host. */
  onHostUrl?: (url: string) => void;
}

/**
 * Transport-independent plugin runtime. It verifies tokens, runs `setup` at init, dispatches route
 * callbacks, and manages the plugin side of scopes. `runPlugin` puts an HTTP server in front of it;
 * the host's in-process backend calls it directly.
 */
export class PluginRuntime {
  public readonly logger: JsonLogger;
  private readonly manifestData: PluginManifest;
  private readonly es: ProxyElasticsearchClient;
  private readonly scopes = new Map<string, ScopeState>();
  private readonly closedScopes = new Set<string>();
  private implementation?: PluginImplementation;
  private initializing?: Promise<void>;
  private hostInfo?: HostInfo;
  private cachedPluginToken?: { token: string; expiresAt: number };

  constructor(private readonly options: PluginRuntimeOptions) {
    this.manifestData = options.definition.manifest;
    this.logger = createJsonLogger({ sink: options.logSink });
    this.es = new ProxyElasticsearchClient(options.transport, (scopeId) =>
      this.callContext(scopeId)
    );
  }

  public get pluginId() {
    return this.manifestData.id;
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

  manifest(): PluginManifest {
    return this.manifestData;
  }

  /** Whether error envelopes should carry stacks (host in dev mode). */
  public get includeStacks() {
    return this.hostInfo?.dev === true;
  }

  async init(request: PluginInitRequest, token: string): Promise<PluginInitResponse> {
    verifyToken(token, this.options.secret, { pluginId: this.pluginId });
    if (request.pluginId !== this.pluginId) {
      throw new PlatformSdkError('bad_request', `init is for "${request.pluginId}", not "${this.pluginId}"`);
    }
    if (request.protocol !== PROTOCOL_VERSION) {
      throw new PlatformSdkError('incompatible', `protocol ${request.protocol} is not supported`);
    }
    for (const [name, major] of Object.entries(this.manifestData.needs)) {
      if (request.modules[name] !== major) {
        throw new PlatformSdkError(
          'incompatible',
          `host offers ${name}@${request.modules[name] ?? 'none'}, plugin needs ${name}@${major}`
        );
      }
    }

    // Init is idempotent: a host that reconnects (url placement) may call it again.
    if (!this.initializing) {
      this.initializing = this.runSetup(request).catch((error) => {
        this.initializing = undefined;
        throw error;
      });
    }
    await this.initializing;
    return { ok: true };
  }

  private async runSetup(request: PluginInitRequest) {
    this.hostInfo = request.host.info;
    this.options.onHostUrl?.(request.host.url);
    if (request.logLevel) {
      this.logger.setLevel(request.logLevel);
    }

    const sdk: PluginSdk<unknown> = {
      manifest: this.manifestData,
      host: request.host.info,
      logger: this.logger,
      config: { get: () => request.config },
      licensing: {
        getLicense: async () => (await this.callHost('licensing_v1_getLicense', {})).license,
      },
      elasticsearch: { asInternalUser: this.es.forScope('internalUser') },
    };

    const implementation = await this.options.definition.setup(sdk);
    const declared = (this.manifestData.contributes.routes ?? []).map((route) => route.id);
    const implemented = Object.keys(implementation.routes ?? {});
    const missing = declared.filter((id) => !implemented.includes(id));
    const extra = implemented.filter((id) => !declared.includes(id));
    if (missing.length > 0 || extra.length > 0) {
      throw new PlatformSdkError(
        'internal_error',
        `route implementations do not match the manifest (missing: [${missing.join(', ')}], ` +
          `not declared: [${extra.join(', ')}])`
      );
    }
    this.implementation = implementation;
    this.logger.debug('plugin initialized', { routes: declared.length });
  }

  async invokeRoute(
    request: HttpRoutesInvokeRequest,
    token: string,
    signal?: AbortSignal
  ): Promise<HttpRoutesInvokeResponse> {
    const claims = verifyToken(token, this.options.secret, {
      pluginId: this.pluginId,
      scope: 'required',
    });
    if (claims.scopeId !== request.scope.id) {
      throw new PlatformSdkError('unauthorized', 'token scope does not match the request scope');
    }
    if (!this.implementation) {
      throw new PlatformSdkError('unavailable', 'plugin is not initialized');
    }
    const route = this.implementation.routes?.[request.routeId];
    if (!route) {
      throw new PlatformSdkError('not_found', `unknown route id "${request.routeId}"`);
    }
    if (request.scope.elasticsearch.mode !== 'proxy') {
      throw new PlatformSdkError('not_available', 'elasticsearch direct mode is not implemented');
    }

    const { handler, validate } = normalizeRoute(route);
    const scopeId = request.scope.id;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    this.scopes.set(scopeId, { token, controller });

    try {
      let params = request.request.params;
      let query = request.request.query;
      let body = request.request.body;
      try {
        params = runValidator(validate?.params, params, VALIDATION_NAMESPACES.params);
        query = runValidator(validate?.query, query, VALIDATION_NAMESPACES.query);
        body = runValidator(validate?.body, body, VALIDATION_NAMESPACES.body);
      } catch (error) {
        return { response: responseFactory.badRequest({ body: error.message }) };
      }

      const scope: RequestScope = {
        id: scopeId,
        signal: controller.signal,
        requestId: claims.requestId,
        space: claims.space,
        principal: claims.principal ?? null,
        license: request.scope.license,
        logger: this.logger.withScope(scopeId),
        elasticsearch: {
          access: request.scope.elasticsearch,
          asCurrentUser: this.es.forScope('currentUser', scopeId),
          asInternalUser: this.es.forScope('internalUser', scopeId),
        },
        identity: {
          getCurrentUser: async () =>
            (await this.callHost('identity_v1_getCurrentUser', {}, scopeId)).user,
        },
        licensing: {
          getLicense: async () =>
            request.scope.license ??
            (await this.callHost('licensing_v1_getLicense', {}, scopeId)).license,
        },
      };

      const response: SdkResponse = await handler(
        { ...request.request, params, query, body },
        scope,
        responseFactory
      );
      return { response };
    } finally {
      signal?.removeEventListener('abort', onAbort);
      this.closeScope(scopeId);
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

  private callContext(scopeId: string | undefined): ProxyCallContext {
    if (scopeId === undefined) {
      return { token: this.pluginToken() };
    }
    const state = this.scopes.get(scopeId);
    if (!state) {
      throw new PlatformSdkError(
        'scope_closed',
        this.closedScopes.has(scopeId)
          ? `scope ${scopeId} is closed; it cannot be used after the handler returned`
          : `scope ${scopeId} is unknown`
      );
    }
    return { token: state.token, signal: state.controller.signal };
  }

  private async callHost<K extends HostOperationId>(
    operationId: K,
    body: HostOperationTypes[K]['request'],
    scopeId?: string
  ): Promise<HostOperationTypes[K]['response']> {
    const operation = HOST_OPERATIONS[operationId];
    if ('module' in operation && this.manifestData.needs[operation.module.name] === undefined) {
      throw new PlatformSdkError(
        'forbidden',
        `module "${operation.module.name}" is not listed in the manifest "needs"`
      );
    }
    const context = this.callContext(scopeId);
    return this.options.transport.call(operationId, body, context);
  }

  /** Short-lived token for unscoped host calls, reused for up to 30 seconds. */
  private pluginToken() {
    const now = Date.now();
    if (!this.cachedPluginToken || this.cachedPluginToken.expiresAt <= now) {
      this.cachedPluginToken = {
        token: signToken({ pluginId: this.pluginId }, this.options.secret, { ttlSeconds: 60 }),
        expiresAt: now + 30_000,
      };
    }
    return this.cachedPluginToken.token;
  }

  /** Number of open scopes, for tests and diagnostics. */
  public get openScopeCount() {
    return this.scopes.size;
  }
}

function normalizeRoute(route: RouteImplementation | RouteImplementation['handler']) {
  return typeof route === 'function' ? { handler: route, validate: undefined } : route;
}

function runValidator<T>(validator: LocalValidator<T> | undefined, value: T, namespace: string) {
  return validator ? validator.validate(value, {}, namespace) : value;
}
