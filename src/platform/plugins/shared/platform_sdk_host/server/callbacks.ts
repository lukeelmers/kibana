/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { CoreStart, KibanaRequest } from '@kbn/core/server';
import type { LicensingPluginStart } from '@kbn/licensing-plugin/server';
import {
  PROTOCOL_VERSION,
  type CallbackEnvelope,
  type LicenseSnapshot,
  type Principal,
  type RouteDeclaration,
  type TaskScopeData,
} from '@kbn/platform-sdk';
import { toLicenseSnapshot } from './license';
import type { RegisteredPlugin } from './registered_plugin';
import type { HostScope, ScopeStore } from './scopes';

export interface CallbackFactoryDeps {
  scopes: ScopeStore;
  /** Base URL of the host API sent in every envelope. */
  hostUrl(): string;
  /** Server UUID of this Kibana, sent in every envelope (`host.instanceId`). */
  instanceId: string;
  getLicensing(): LicensingPluginStart | undefined;
  locale(): string;
  callbackTimeoutMs: number;
  maxScopeLifetimeMs: number;
  maxBodyBytes: number;
}

/** A scope opened for 1 callback, and the envelope that describes it to the plugin. */
export interface OpenCallback {
  envelope: CallbackEnvelope;
  scope: HostScope;
  /** How long the host waits for the callback; equals the scope's lifetime. */
  timeoutMs: number;
  close(): void;
}

/**
 * Opens scopes and builds callback envelopes. A scope lives as long as its callback: the caller
 * closes it when the callback settles, and it closes on its own at its deadline.
 */
export class CallbackFactory {
  constructor(private readonly deps: CallbackFactoryDeps) {}

  /** A background scope, for lifecycle and event callbacks. No user, no `asCurrentUser`. */
  async openBackground(plugin: RegisteredPlugin): Promise<OpenCallback> {
    const timeoutMs = Math.min(this.deps.callbackTimeoutMs, this.deps.maxScopeLifetimeMs);
    const license = await this.license(plugin);
    const scope = this.deps.scopes.openScope({
      pluginId: plugin.id,
      kind: 'background',
      lifetimeMs: timeoutMs,
      maxBodyBytes: this.deps.maxBodyBytes,
    });
    return this.finish(scope, timeoutMs, { principal: null, license });
  }

  /**
   * A background scope for 1 task run. It lives as long as the task type's timeout (capped by
   * `maxScopeLifetime`). The task's fake request stays here, for `as: taskUser` only.
   */
  async openTask(
    plugin: RegisteredPlugin,
    task: TaskScopeData,
    taskRequest: KibanaRequest | undefined,
    taskTimeoutMs: number
  ): Promise<OpenCallback> {
    const timeoutMs = Math.min(taskTimeoutMs, this.deps.maxScopeLifetimeMs);
    const license = await this.license(plugin);
    const scope = this.deps.scopes.openScope({
      pluginId: plugin.id,
      kind: 'background',
      task,
      ...(taskRequest ? { taskRequest } : {}),
      lifetimeMs: timeoutMs,
      maxBodyBytes: this.deps.maxBodyBytes,
    });
    return this.finish(scope, timeoutMs, { principal: null, license, task });
  }

  /** A request scope for 1 Kibana HTTP request to a manifest route. */
  async openRequest(
    plugin: RegisteredPlugin,
    route: RouteDeclaration,
    request: KibanaRequest,
    coreStart: CoreStart
  ): Promise<OpenCallback> {
    const routeTimeout = route.options?.timeout?.idleSocket ?? this.deps.callbackTimeoutMs;
    return this.openForRequest(plugin, request, coreStart, {
      timeoutMs: routeTimeout,
      maxBodyBytes: route.options?.body?.maxBytes,
    });
  }

  /**
   * A request scope for a Kibana request that did not come through a manifest route: another
   * Kibana plugin called the plugin's contract with its own request (contract methods with
   * `scope: request`). The scope acts as that request's user.
   */
  async openForRequest(
    plugin: RegisteredPlugin,
    request: KibanaRequest,
    coreStart: CoreStart,
    options: { timeoutMs?: number; maxBodyBytes?: number } = {}
  ): Promise<OpenCallback> {
    const timeoutMs = Math.min(
      options.timeoutMs ?? this.deps.callbackTimeoutMs,
      this.deps.maxScopeLifetimeMs
    );
    const license = await this.license(plugin);
    const user = coreStart.security.authc.getCurrentUser(request);
    const principal: Principal | null = user
      ? {
          username: user.username,
          roles: [...user.roles],
          ...(user.profile_uid ? { profile_uid: user.profile_uid } : {}),
        }
      : null;
    const scope = this.deps.scopes.openScope({
      pluginId: plugin.id,
      kind: 'request',
      request,
      lifetimeMs: timeoutMs,
      maxBodyBytes: Math.max(this.deps.maxBodyBytes, options.maxBodyBytes ?? 0),
    });
    return this.finish(scope, timeoutMs, {
      principal,
      license,
      // Core resolves the space on every request, fake ones included; the base path is a fallback.
      space: request.spaceId ?? spaceFromBasePath(coreStart.http.basePath.get(request)),
      requestId: request.id,
    });
  }

  private finish(
    scope: HostScope,
    timeoutMs: number,
    data: {
      principal: Principal | null;
      license?: LicenseSnapshot;
      space?: string;
      requestId?: string;
      task?: TaskScopeData;
    }
  ): OpenCallback {
    const envelope: CallbackEnvelope = {
      host: {
        url: this.deps.hostUrl(),
        protocol: PROTOCOL_VERSION,
        instanceId: this.deps.instanceId,
      },
      scope: {
        id: scope.id,
        token: scope.token,
        kind: scope.kind,
        deadline: scope.deadline,
        principal: data.principal,
        ...(data.space !== undefined ? { space: data.space } : {}),
        ...(data.requestId !== undefined ? { requestId: data.requestId } : {}),
        locale: this.deps.locale(),
        ...(data.license ? { license: data.license } : {}),
        elasticsearch: { mode: 'proxy' },
        ...(data.task ? { task: data.task } : {}),
      },
    };
    return {
      envelope,
      scope,
      timeoutMs,
      close: () => this.deps.scopes.closeScope(scope),
    };
  }

  private async license(plugin: RegisteredPlugin) {
    const licensing = this.deps.getLicensing();
    if (!Object.hasOwn(plugin.manifest.needs, 'licensing') || !licensing) {
      return undefined;
    }
    return toLicenseSnapshot(await licensing.getLicense());
  }
}

function spaceFromBasePath(basePath: string) {
  const match = /\/s\/([a-z0-9_-]+)$/.exec(basePath);
  return match ? match[1] : 'default';
}
