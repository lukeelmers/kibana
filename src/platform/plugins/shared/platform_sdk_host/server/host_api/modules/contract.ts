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

/**
 * contract@1.0, the plugin-to-shell half: delivers an event declared in `contributes.contractEvents`
 * to the handler the plugin's Kibana shell gave `registerPlugin` (`contract.onEvent`), and waits
 * for it. In a request scope the handler also gets the scope's KibanaRequest, which never leaves
 * Kibana. The shell-to-plugin half (`contract_v1_invoke`) is in `contract_client.ts`.
 */
export const contractModule: HostModule = {
  name: 'contract',
  version: '1.0',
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
        try {
          await plugin.emitContractEvent(event, body.data, scope.request);
        } catch (error) {
          throw new PlatformSdkError(
            'internal_error',
            `the shell handler for "${event}" failed: ${error.message}`
          );
        }
        return { ok: true as const };
      },
    }),
  ],
};
