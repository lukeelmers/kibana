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
 * telemetry@1.0 (EBT events only). Event types are registered with Kibana's analytics client from
 * the manifest at setup; this reports 1 event of a declared type. Kibana's analytics client queues
 * it and validates it against the schema in development mode (a failure there is `bad_request`).
 */
export const telemetryModule: HostModule = {
  name: 'telemetry',
  version: '1.0',
  operations: [
    defineOperation({
      operationId: 'telemetry_v1_reportEvent',
      scope: 'any',
      handler: ({ plugin, services }, body) => {
        const eventType = body?.eventType;
        const declared = (plugin.manifest.contributes.telemetryEvents ?? []).some(
          (event) => event.eventType === eventType
        );
        if (!declared) {
          throw new PlatformSdkError(
            'forbidden',
            `plugin "${plugin.id}" did not declare the telemetry event type "${eventType}"`
          );
        }
        if (typeof body.data !== 'object' || body.data === null || Array.isArray(body.data)) {
          throw new PlatformSdkError('bad_request', '"data" must be an object');
        }
        try {
          services.coreStart().analytics.reportEvent(eventType, body.data);
        } catch (error) {
          throw new PlatformSdkError('bad_request', `invalid ${eventType} event: ${error.message}`);
        }
        return { ok: true as const };
      },
    }),
  ],
};
