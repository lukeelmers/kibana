/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import {
  PlatformSdkError,
  TELEMETRY_MAX_EVENT_BYTES,
  compileEbtSchema,
  type EbtValidator,
  type PluginManifest,
} from '@kbn/platform-sdk';
import { defineOperation, type HostModule } from './types';

/** Compiled validators per manifest (built once, on first use). */
const validators = new WeakMap<PluginManifest, Map<string, EbtValidator>>();

function validatorFor(manifest: PluginManifest, eventType: string) {
  let byType = validators.get(manifest);
  if (!byType) {
    byType = new Map(
      (manifest.contributes.telemetryEvents ?? []).map((event) => [
        event.eventType,
        compileEbtSchema(event.schema),
      ])
    );
    validators.set(manifest, byType);
  }
  return byType.get(eventType);
}

/**
 * telemetry@1.0 (EBT events only). Event types are registered with Kibana's analytics client from
 * the manifest at setup; this reports 1 event of a declared type. The host validates every event
 * against the declared schema, in every mode (Kibana's analytics client only checks in development
 * mode), and refuses events over 64 KiB of JSON: both are `400 bad_request`.
 */
export const telemetryModule: HostModule = {
  name: 'telemetry',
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
        const size = Buffer.byteLength(JSON.stringify(body.data));
        if (size > TELEMETRY_MAX_EVENT_BYTES) {
          throw new PlatformSdkError(
            'bad_request',
            `${eventType} event is ${size} bytes of JSON; the limit is ${TELEMETRY_MAX_EVENT_BYTES}`
          );
        }
        const problem = validatorFor(plugin.manifest, eventType)?.(body.data);
        if (problem) {
          throw new PlatformSdkError('bad_request', `invalid ${eventType} event: ${problem}`);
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
