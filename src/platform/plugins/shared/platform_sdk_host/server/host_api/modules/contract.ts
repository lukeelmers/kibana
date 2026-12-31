/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { PlatformSdkError } from '@kbn/platform-sdk';
import { defineOperation, type HostModule } from './types';

/** Longest time an emit waits for the shell's handler. The event is delivered at most once. */
export const CONTRACT_EMIT_TIMEOUT_MS = 5000;

/**
 * contract@1.0, the plugin-to-shell half: delivers an event declared in `contributes.contractEvents`
 * to the handler the plugin's Kibana shell gave `registerPlugin` (`contract.onEvent`), and waits
 * for it at most `CONTRACT_EMIT_TIMEOUT_MS` (a slow handler then keeps running, and the emit
 * answers `504 timeout`), so a slow listener cannot hold the plugin's scope until its deadline.
 * Plugins emit after their own write committed; a failed or timed-out emit does not undo it. In a request scope the handler also gets the scope's KibanaRequest, which never leaves
 * Kibana. The shell-to-plugin half (`contract_v1_invoke`) is in `contract_client.ts`.
 */
export const contractModule: HostModule = {
  name: 'contract',
  operations: [
    defineOperation({
      operationId: 'contract_v1_emit',
      scope: 'any',
      handler: async ({ plugin, scope }, body) => {
        const event = body?.event;
        const declared = (plugin.manifest.contributes.contractEvents ?? []).some(
          (e) => e.name === event
        );
        if (!declared) {
          throw new PlatformSdkError(
            'forbidden',
            `plugin "${plugin.id}" did not declare the contract event "${event}"`
          );
        }
        let timer: NodeJS.Timeout | undefined;
        const timedOut = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new PlatformSdkError(
                  'timeout',
                  `the shell handler for "${event}" did not finish in ${CONTRACT_EMIT_TIMEOUT_MS} ms`
                )
              ),
            CONTRACT_EMIT_TIMEOUT_MS
          );
        });
        try {
          await Promise.race([plugin.emitContractEvent(event, body.data, scope.request), timedOut]);
        } catch (error) {
          if (error instanceof PlatformSdkError) throw error;
          throw new PlatformSdkError(
            'internal_error',
            `the shell handler for "${event}" failed: ${error.message}`
          );
        } finally {
          clearTimeout(timer);
        }
        return { ok: true as const };
      },
    }),
  ],
};
