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
import type { TaskManagerStartContract } from '@kbn/task-manager-plugin/server';
import type {
  HostDescriptor,
  HostOperationId,
  HostOperationTypes,
  PluginManifest,
  VersionedFeatureId,
} from '@kbn/platform-sdk';
import type { HostScope } from '../../scopes';

/** What the dispatcher knows about the calling plugin. */
export interface DispatchTarget {
  readonly id: string;
  readonly manifest: PluginManifest;
  readonly secret: string;
  hasPermission(permission: string): boolean;
  /**
   * The version negotiated for a module in `needs` (same major as needed, served minor). The
   * dispatcher refuses operations of another major.
   */
  negotiatedVersion?(module: string): string | undefined;
  /** Logs a security-relevant action of the plugin (e.g. a task scheduled with user credentials). */
  audit?(message: string): void;
  /** Re-logs a plugin record. `scopeId` is the scope the record was sent in, when known. */
  relog(record: unknown, scopeId?: string): boolean;
  /** Delivers a contract event to the plugin's Kibana shell and waits for its handler. */
  emitContractEvent(event: string, data: unknown, request?: KibanaRequest): Promise<void>;
}

/** Kibana services the module handlers use. */
export interface HostServices {
  /** Throws `unavailable` before Kibana has started. */
  coreStart(): CoreStart;
  getLicensing(): LicensingPluginStart | undefined;
  getTaskManager(): TaskManagerStartContract | undefined;
  readonly descriptor: HostDescriptor;
  /** Ids of every registered SDK plugin (task id ownership). */
  sdkPluginIds?(): readonly string[];
}

/** Everything a handler gets for 1 authenticated host call. */
export interface HostCallContext {
  plugin: DispatchTarget;
  /** The open scope the call was made in. */
  scope: HostScope;
  /** Aborts when the scope closes or the caller goes away. */
  signal: AbortSignal;
  services: HostServices;
}

/** The scope kind an operation needs: `request` refuses background scopes with `not_available`. */
export type ScopeRequirement = 'any' | 'request';

/**
 * 1 host operation. `scope` and `permission` are static for most operations; an operation whose
 * access depends on its input (e.g. `elasticsearch_v1_request` with `as`) gives a function.
 * The body is untrusted JSON: the handler validates it.
 */
export interface HostOperation<K extends HostOperationId = HostOperationId> {
  operationId: K;
  scope: ScopeRequirement | ((body: HostOperationTypes[K]['request']) => ScopeRequirement);
  permission?: string | ((body: HostOperationTypes[K]['request']) => string | undefined);
  /**
   * Module minors this body uses (fields added after x.0). The dispatcher refuses the call with
   * `403 forbidden` when the plugin's `needs` declares an older minor, even if the host serves it.
   */
  features?: (body: HostOperationTypes[K]['request']) => VersionedFeatureId[];
  handler(
    context: HostCallContext,
    body: HostOperationTypes[K]['request']
  ): Promise<HostOperationTypes[K]['response']> | HostOperationTypes[K]['response'];
}

/**
 * A host module: 1 file per module under `host_api/modules`, listed in `modules/index.ts`.
 * Adding a module does not touch the dispatcher.
 */
export interface HostModule {
  /**
   * Catalog name, or `host` for the protocol-level operations. The versions served come from the
   * catalog (`MODULE_CATALOG[].versions`) only.
   */
  name: string;
  operations: HostOperation[];
}

/** Gives type inference for 1 operation of a module. */
export function defineOperation<K extends HostOperationId>(operation: HostOperation<K>) {
  return operation as unknown as HostOperation;
}
