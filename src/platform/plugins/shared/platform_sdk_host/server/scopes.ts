/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { randomBytes } from 'crypto';
import type { KibanaRequest } from '@kbn/core/server';
import type { ScopeKind, TaskScopeData } from '@kbn/platform-sdk';
import { generateSecret } from '@kbn/platform-sdk-node';

/** How many closed scope tokens to remember, to answer `scope_closed` instead of `unauthorized`. */
const CLOSED_SCOPE_MEMORY = 5000;

/**
 * A scope on the host side. It is the only source of authority for host calls: a plugin can call
 * the host only with the token of a scope the host opened for it, while that scope is open.
 * The real `KibanaRequest` stays here. This is the wire form of remotable's
 * `lease.asScoped({ request, signal })` and `RemoteScope.getRequest()`.
 */
export interface HostScope {
  /** Correlation id, safe to log. */
  readonly id: string;
  /** Opaque bearer authority (32 random bytes). Never logged. */
  readonly token: string;
  readonly pluginId: string;
  readonly kind: ScopeKind;
  /** The end user request. Request scopes only. */
  readonly request?: KibanaRequest;
  /** The task a background scope was opened for (tasks_v1_run). */
  readonly task?: TaskScopeData;
  /**
   * The fake request Task Manager built from the task's API key. Background task scopes only; used
   * only for `as: taskUser`, never as a request scope.
   */
  readonly taskRequest?: KibanaRequest;
  /** Epoch milliseconds at which the scope closes on its own. */
  readonly deadline: number;
  /** Largest host API body accepted for calls in this scope. */
  readonly maxBodyBytes: number;
  /** Aborted when the scope closes. */
  readonly controller: AbortController;
}

export interface OpenScopeOptions {
  pluginId: string;
  kind: ScopeKind;
  request?: KibanaRequest;
  task?: TaskScopeData;
  taskRequest?: KibanaRequest;
  /** Scope lifetime in milliseconds. The scope closes when it elapses, even if never closed. */
  lifetimeMs: number;
  maxBodyBytes: number;
}

export type ScopeLookup =
  | { state: 'open'; scope: HostScope }
  | { state: 'closed'; pluginId: string }
  | { state: 'unknown' };

export class ScopeStore {
  private readonly open = new Map<string, { scope: HostScope; timer: NodeJS.Timeout }>();
  /** Closed token to plugin id, so a late call can be authenticated and told `scope_closed`. */
  private readonly closed = new Map<string, string>();

  openScope({
    pluginId,
    kind,
    request,
    task,
    taskRequest,
    lifetimeMs,
    maxBodyBytes,
  }: OpenScopeOptions): HostScope {
    if (kind === 'request' && !request) {
      throw new Error('a request scope needs a KibanaRequest');
    }
    if (kind === 'request' && (task || taskRequest)) {
      throw new Error('a task scope is a background scope');
    }
    const scope: HostScope = {
      id: randomBytes(8).toString('hex'),
      token: generateSecret(),
      pluginId,
      kind,
      ...(request ? { request } : {}),
      ...(task ? { task } : {}),
      ...(taskRequest ? { taskRequest } : {}),
      deadline: Date.now() + lifetimeMs,
      maxBodyBytes,
      controller: new AbortController(),
    };
    const timer = setTimeout(() => this.closeScope(scope), lifetimeMs);
    timer.unref();
    this.open.set(scope.token, { scope, timer });
    return scope;
  }

  /** Resolves a token presented on a host call. Does not authenticate the caller. */
  lookup(token: string | undefined): ScopeLookup {
    if (!token) return { state: 'unknown' };
    const entry = this.open.get(token);
    if (entry) return { state: 'open', scope: entry.scope };
    const pluginId = this.closed.get(token);
    return pluginId !== undefined ? { state: 'closed', pluginId } : { state: 'unknown' };
  }

  /** Closes the scope and aborts every in-flight host call made for it. Idempotent. */
  closeScope(scope: HostScope) {
    const entry = this.open.get(scope.token);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.open.delete(scope.token);
    scope.controller.abort();
    this.closed.set(scope.token, scope.pluginId);
    if (this.closed.size > CLOSED_SCOPE_MEMORY) {
      const oldest = this.closed.keys().next().value;
      if (oldest !== undefined) this.closed.delete(oldest);
    }
  }

  closeAll() {
    for (const { scope } of [...this.open.values()]) {
      this.closeScope(scope);
    }
  }

  public get size() {
    return this.open.size;
  }
}
