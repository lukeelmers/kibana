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
  ModuleVersion,
  PluginManifest,
} from '@kbn/platform-sdk';
import type { HostScope } from '../../scopes';

/** What the dispatcher knows about the calling plugin. */
export interface DispatchTarget {
  readonly id: string;
  readonly manifest: PluginManifest;
  readonly secret: string;
  hasPermission(permission: string): boolean;
  relog(record: unknown): boolean;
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
  /** Catalog name, or `host` for the protocol-level operations. */
  name: string;
  /** Version served, `"<major>.<minor>"`. Must match the catalog. */
  version: ModuleVersion;
  operations: HostOperation[];
}

/** Gives type inference for 1 operation of a module. */
export function defineOperation<K extends HostOperationId>(operation: HostOperation<K>) {
  return operation as unknown as HostOperation;
}
