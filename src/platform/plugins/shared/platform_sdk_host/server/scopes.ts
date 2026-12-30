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
import { PlatformSdkError } from '@kbn/platform-sdk';

/** How many closed scope ids to remember, to tell "closed" apart from "never existed". */
const CLOSED_SCOPE_MEMORY = 5000;

/**
 * A scope on the host side: the real `KibanaRequest` stays here, under a random id. This is the
 * wire form of remotable's `lease.asScoped({ request, signal })` and `RemoteScope.getRequest()`.
 */
export interface HostScope {
  readonly id: string;
  readonly pluginId: string;
  readonly request: KibanaRequest;
  /** Aborted when the scope closes or the Kibana request is aborted. */
  readonly controller: AbortController;
}

export class ScopeStore {
  private readonly open = new Map<string, HostScope>();
  private readonly closed = new Set<string>();

  openScope(pluginId: string, request: KibanaRequest): HostScope {
    const scope: HostScope = {
      id: randomBytes(16).toString('base64url'),
      pluginId,
      request,
      controller: new AbortController(),
    };
    this.open.set(scope.id, scope);
    return scope;
  }

  /** Resolves a scope id for a host call. Throws `scope_closed` or `unauthorized`. */
  getScope(scopeId: string, pluginId: string): HostScope {
    const scope = this.open.get(scopeId);
    if (!scope) {
      throw new PlatformSdkError(
        'scope_closed',
        this.closed.has(scopeId)
          ? `scope ${scopeId} is closed`
          : `scope ${scopeId} is unknown or closed`,
        { details: { scopeId } }
      );
    }
    if (scope.pluginId !== pluginId) {
      throw new PlatformSdkError('unauthorized', 'scope belongs to another plugin');
    }
    return scope;
  }

  /** Closes the scope and aborts every in-flight host call made for it. Idempotent. */
  closeScope(scopeId: string) {
    const scope = this.open.get(scopeId);
    if (!scope) return;
    this.open.delete(scopeId);
    scope.controller.abort();
    this.closed.add(scopeId);
    if (this.closed.size > CLOSED_SCOPE_MEMORY) {
      const oldest = this.closed.values().next().value;
      if (oldest !== undefined) this.closed.delete(oldest);
    }
  }

  closeAll() {
    for (const id of [...this.open.keys()]) {
      this.closeScope(id);
    }
  }

  public get size() {
    return this.open.size;
  }
}
