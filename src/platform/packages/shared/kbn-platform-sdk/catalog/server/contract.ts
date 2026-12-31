/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * contract@1. Implemented on the PoC branch (`kibana-split-poc` 632c41f97152,
 * `src/modules/contract.ts`); restated here.
 *
 * How a plugin that moved behind the boundary keeps serving the setup and start contract other
 * Kibana plugins consume in process. The contract stays in the plugin's Kibana shell with the same
 * TypeScript types; only execution crosses. The shell calls a declared method with JSON arguments
 * (and, for `scope: request`, the consumer's request); the host opens a scope and calls `invoke`.
 * The plugin emits declared events with `emit`, and the shell's in-process listeners receive them.
 *
 * This module is the only one about what a plugin provides rather than what it consumes, so it
 * replaces no audited API. It matters for coverage: 94 of 240 server plugins provide a contract
 * another plugin calls in process. It can serve a provided contract whose methods take and return
 * JSON and whose events carry JSON. It cannot serve contracts that hand out functions, class
 * instances, live clients, observables or registries that consumers call synchronously (for
 * example `secrets`, `logsDataAccess` services built over live clients, `anonymization`'s
 * function-valued contract, `uiActions`). It is a compatibility layer for in-process consumers; an
 * out-of-process consumer needs a versioned public API of the provider instead.
 */

import type { JsonValue } from '../types';
import { defineModule } from '../types';

/** Entry of `manifest.contributes.contractMethods`. */
export interface ContractMethodDeclaration {
  name: string;
  /** `request`: the shell passes the consumer's request. `background`: no request. */
  scope: 'request' | 'background';
}

/** Entry of `manifest.contributes.contractEvents`. */
export interface ContractEventDeclaration {
  name: string;
}

export interface ContractContributions {
  /** Owned by `contract`. */
  contractMethods: ContractMethodDeclaration[];
  /** Owned by `contract`. */
  contractEvents: ContractEventDeclaration[];
}

export interface ContractCallbacks {
  /**
   * Runs 1 contract method. A plugin error with an HTTP status comes back as an error envelope with
   * `details.status`, so the shell can rethrow an equivalent error.
   */
  invoke(input: { method: string; args: JsonValue[] }): Promise<{ result: JsonValue }>;
}

export interface ContractHostCalls {
  /** Emits 1 declared event; the host awaits the shell's handler. */
  emit(params: { event: string; data: JsonValue }): Promise<{ ok: true }>;
}

export const CONTRACT_MODULE = defineModule<
  ContractHostCalls,
  ContractCallbacks,
  ContractContributions
>({
  name: 'contract',
  side: 'server',
  version: '1.0',
  status: 'implemented',
  kinds: ['manifest', 'callbacks', 'host_calls'],
  owner: '@elastic/kibana-core',
  description:
    "Serves the plugin's existing in-process setup and start contract from its Kibana shell: method callbacks and events.",
  contributions: {
    contractMethods: {
      summary: 'Contract methods the shell forwards.',
      replaces: [],
      since: '1.0',
    },
    contractEvents: { summary: 'Contract events the plugin emits.', replaces: [], since: '1.0' },
  },
  hostCalls: {
    emit: { summary: 'Emit 1 contract event.', replaces: [], since: '1.0', scope: 'any' },
  },
  callbacks: {
    invoke: { summary: 'Run 1 contract method.', replaces: [], since: '1.0', scope: 'any' },
  },
  permissions: [],
  omitted: [],
});
