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
  PlatformSdkError,
  declaresFeature,
  getCatalogEntry,
  parseModuleVersion,
  undeclaredFeatureMessage,
  type HostOperationId,
  type HostOperationTypes,
  type OperationDescriptor,
} from '@kbn/platform-sdk';
import { credentialsMatch } from '@kbn/platform-sdk-node';
import type { HostScope, ScopeStore } from '../scopes';
import type { DispatchTarget, HostModule, HostServices } from './modules';
import type { HostOperation } from './modules/types';
import type { PluginQuotas } from './quota';

export interface DispatcherDeps {
  modules: readonly HostModule[];
  getTarget(pluginId: string): DispatchTarget | undefined;
  scopes: ScopeStore;
  services: HostServices;
  /** Per-plugin in-flight and rate quotas. None: unlimited (tests). */
  quotas?: PluginQuotas;
  /**
   * The operation table (method, path, module and major of each operation). Defaults to
   * `HOST_OPERATIONS`; tests pass their own to serve fixture modules.
   */
  operationTable?: Readonly<Record<string, OperationDescriptor>>;
  /** Whether a module is implicit (no `needs` entry required). Defaults to the catalog. */
  isImplicit?: (module: string) => boolean;
}

/** The major an implicit module not listed in `needs` is used at (the protocol 1 baseline). */
const IMPLICIT_BASELINE_MAJOR = 1;

/** Credentials presented on a host call, read from the headers only. */
export interface PresentedCredentials {
  /** Value of `authorization: Bearer <secret>`. */
  secret?: string;
  /** Value of `kbn-sdk-scope`. */
  scopeToken?: string;
}

/** A call whose credentials checked out. The body has not been read yet. */
export interface AuthenticatedCall {
  operation: HostOperation;
  target: DispatchTarget;
  scope: HostScope;
}

/**
 * Serves host operations (`spec/host.openapi.yaml`) from the module registry. Used by the HTTP
 * listener and, directly, by the in-process backend. Authority comes from the scope table only:
 * - `authenticate` (headers only, before any body is read): the scope token must name a scope the
 *   host opened, and the secret must be that scope's plugin's secret. The module must be in `needs`,
 *   and the major in the operation's path must be the major the plugin negotiated for it: a plugin
 *   on `savedObjects.client@1.x` cannot call `@2/...` and the reverse. An operation of a major the
 *   host does not serve (a dropped major) is not registered at all (`404 not_found`).
 * - `reserve`: takes 1 call from the plugin's quotas (`429 rate_limited` when over), before the
 *   body is read;
 * - `executeReserved`: checks the scope kind, permission and module minor the operation needs for
 *   this body, then runs the handler with Kibana's real services. `execute` is both.
 */
export class HostApiDispatcher {
  private readonly operations = new Map<
    HostOperationId,
    { module: HostModule; operation: HostOperation }
  >();
  private readonly table: Readonly<Record<string, OperationDescriptor>>;
  private readonly isImplicit: (module: string) => boolean;

  constructor(private readonly deps: DispatcherDeps) {
    this.table = deps.operationTable ?? HOST_OPERATIONS;
    this.isImplicit = deps.isImplicit ?? ((name) => getCatalogEntry(name)?.implicit === true);
    const served = deps.services?.descriptor?.modules ?? {};
    for (const module of deps.modules) {
      for (const operation of module.operations) {
        if (this.operations.has(operation.operationId)) {
          throw new Error(`host operation ${operation.operationId} is registered twice`);
        }
        const descriptor = this.table[operation.operationId];
        if (!descriptor) {
          throw new Error(`host operation ${operation.operationId} has no descriptor`);
        }
        // Only the majors the host serves are reachable: dropping a major from the catalog drops
        // its operations, even if a module file still holds their handlers.
        if (descriptor.module && !this.isImplicit(descriptor.module.name)) {
          const majors = (
            Object.hasOwn(served, descriptor.module.name) ? served[descriptor.module.name] : []
          ).map((version) => parseModuleVersion(version)?.major);
          if (!majors.includes(descriptor.module.major)) continue;
        }
        this.operations.set(operation.operationId, { module, operation });
      }
    }
  }

  /** The operation served at `method path`, if any. */
  operationAt(method: string | undefined, path: string): HostOperationId | undefined {
    return Object.values(this.table).find(
      (op) =>
        op.method === method &&
        op.path === path &&
        this.operations.has(op.operationId as HostOperationId)
    )?.operationId as HostOperationId | undefined;
  }

  authenticate(operationId: HostOperationId, credentials: PresentedCredentials): AuthenticatedCall {
    const registered = this.operations.get(operationId);
    if (!registered) {
      throw new PlatformSdkError('not_found', `unknown operation ${operationId}`);
    }
    // 1 message for every authentication failure, so callers cannot probe plugin ids or tokens.
    const unauthorized = new PlatformSdkError('unauthorized', 'unauthorized');
    const lookup = this.deps.scopes.lookup(credentials.scopeToken);
    const pluginId =
      lookup.state === 'open'
        ? lookup.scope.pluginId
        : lookup.state === 'closed'
          ? lookup.pluginId
          : undefined;
    const target = pluginId !== undefined ? this.deps.getTarget(pluginId) : undefined;
    if (!target || !credentialsMatch(credentials.secret, target.secret)) {
      throw unauthorized;
    }
    if (lookup.state !== 'open') {
      throw new PlatformSdkError('scope_closed', 'the scope is closed');
    }

    const descriptor = this.table[operationId];
    if (descriptor.module) {
      const { name, major } = descriptor.module;
      const listed = Object.hasOwn(target.manifest.needs, name);
      if (!listed && !this.isImplicit(name)) {
        throw new PlatformSdkError(
          'forbidden',
          `plugin "${target.id}" does not list module "${name}" in needs`
        );
      }
      const negotiated = listed
        ? parseModuleVersion(target.negotiatedVersion?.(name) ?? target.manifest.needs[name])?.major
        : IMPLICIT_BASELINE_MAJOR;
      if (negotiated !== major) {
        throw new PlatformSdkError(
          'forbidden',
          `plugin "${target.id}" negotiated ${name}@${
            listed
              ? (target.negotiatedVersion?.(name) ?? target.manifest.needs[name])
              : IMPLICIT_BASELINE_MAJOR
          }; ${name}@${major} operations are not available to it`
        );
      }
    }
    return { operation: registered.operation, target, scope: lookup.scope };
  }

  /**
   * Takes 1 call from the plugin's quotas (`429 rate_limited` when over). The HTTP listener does
   * it right after `authenticate`, before reading the body, so a slow upload counts against the
   * plugin's in-flight limit for as long as it is read. Call the returned function when the call
   * ends.
   */
  reserve(call: AuthenticatedCall): () => void {
    return this.deps.quotas?.acquire(call.target.id) ?? (() => {});
  }

  /** Runs a call whose quota was taken with `reserve`. */
  async executeReserved<K extends HostOperationId>(
    call: AuthenticatedCall,
    body: HostOperationTypes[K]['request'],
    signal?: AbortSignal
  ): Promise<HostOperationTypes[K]['response']> {
    return this.run<K>(call, body, signal);
  }

  async execute<K extends HostOperationId>(
    call: AuthenticatedCall,
    body: HostOperationTypes[K]['request'],
    signal?: AbortSignal
  ): Promise<HostOperationTypes[K]['response']> {
    const release = this.reserve(call);
    try {
      return await this.run<K>(call, body, signal);
    } finally {
      release();
    }
  }

  private async run<K extends HostOperationId>(
    { operation, target, scope }: AuthenticatedCall,
    body: HostOperationTypes[K]['request'],
    signal?: AbortSignal
  ): Promise<HostOperationTypes[K]['response']> {
    const needs = typeof operation.scope === 'function' ? operation.scope(body) : operation.scope;
    if (needs === 'request' && scope.kind !== 'request') {
      throw new PlatformSdkError(
        'not_available',
        `${operation.operationId} needs a request scope; this is a ${scope.kind} scope`
      );
    }
    const permission =
      typeof operation.permission === 'function'
        ? operation.permission(body)
        : operation.permission;
    if (permission !== undefined && !target.hasPermission(permission)) {
      throw new PlatformSdkError(
        'forbidden',
        `plugin "${target.id}" does not have the "${permission}" permission`
      );
    }
    for (const feature of operation.features?.(body) ?? []) {
      if (!declaresFeature(target.manifest.needs, feature)) {
        throw new PlatformSdkError(
          'forbidden',
          undeclaredFeatureMessage(target.manifest.needs, feature)
        );
      }
    }
    const signals = [scope.controller.signal, ...(signal ? [signal] : [])];
    return (await operation.handler(
      {
        plugin: target,
        scope,
        signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],
        services: this.deps.services,
      },
      body as never
    )) as HostOperationTypes[K]['response'];
  }

  /** Both steps, for callers that already hold the body (the in-process transport). */
  async dispatch<K extends HostOperationId>(
    operationId: K,
    body: HostOperationTypes[K]['request'],
    credentials: PresentedCredentials,
    signal?: AbortSignal
  ): Promise<HostOperationTypes[K]['response']> {
    return this.execute<K>(this.authenticate(operationId, credentials), body, signal);
  }
}
