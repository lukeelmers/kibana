/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { CallbackEnvelope } from '../protocol';

/**
 * contract@1
 *
 * How a plugin that moved behind the boundary keeps serving the setup and start contract other
 * Kibana plugins already consume in process. The contract stays in the plugin's Kibana plugin shell
 * (its `plugin.ts`), with the same TypeScript types; only execution crosses:
 * - Methods: `manifest.contributes.contractMethods` lists them. The shell calls one with JSON
 *   arguments and, for `scope: request`, the consumer's `KibanaRequest`. The host opens a scope for
 *   it (a request scope for that request, or a background scope) and calls `contract_v1_invoke`.
 *   Authority is the consumer's request: the plugin acts as that user, exactly like the in-process
 *   client built from that request did.
 * - Events: `manifest.contributes.contractEvents` lists them. The plugin calls `contract_v1_emit`
 *   in its current scope; the host awaits the shell's handler, which gets the data and, in a request
 *   scope, the scope's `KibanaRequest` (so in-process listeners keep their `request` parameter).
 *
 * This is a compatibility layer for in-process consumers. An out-of-process consumer needs a
 * versioned, public API of the plugin instead (an HTTP route, or a future cross-plugin module).
 *
 * Method failures: a plugin error that carries an HTTP status (e.g. a Boom error) comes back as an
 * ErrorEnvelope with that status in `details.status` and its message, so the shell can rethrow an
 * equivalent error.
 */

/** Entry of `manifest.contributes.contractMethods`. Owned by `contract`. */
export interface ContractMethodDeclaration {
  name: string;
  /** `request`: the shell must pass the consumer's request. `background`: no request. */
  scope: 'request' | 'background';
  /** JSON Schemas of `args` (an array) and of the result. Documentation only: never validated. */
  schemas?: { args?: Record<string, unknown>; result?: Record<string, unknown> };
}

/** Entry of `manifest.contributes.contractEvents`. Owned by `contract`. */
export interface ContractEventDeclaration {
  name: string;
}

/** Body of `POST /v1/contract@1/invoke` (host calls plugin). */
export interface ContractInvokeRequest extends CallbackEnvelope {
  method: string;
  /** JSON arguments, as the shell passed them. */
  args: unknown[];
}

export interface ContractInvokeResponse {
  /** JSON result. `null` for methods that return nothing. */
  result: unknown;
}

/** Body of `POST /v1/contract@1/emit` (plugin calls host). */
export interface ContractEmitRequest {
  event: string;
  data: unknown;
}

export interface ContractEmitResponse {
  ok: true;
}
