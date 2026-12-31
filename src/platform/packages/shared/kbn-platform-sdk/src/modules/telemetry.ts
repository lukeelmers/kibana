/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * telemetry@1 (EBT events only in 1.0)
 *
 * Event types are data: `manifest.contributes.telemetryEvents` lists each event type with its EBT
 * schema (the same `schema` object Kibana's `analytics.registerEventType` takes: field `type`,
 * `_meta.description`, `_meta.optional`, `properties`, `items`). The host registers them at setup.
 * `telemetry_v1_reportEvent` reports 1 event of a declared type, in any scope. The host validates
 * every payload against the declared schema (in every mode, unlike the analytics client's own
 * development-only check) and refuses payloads over `TELEMETRY_MAX_EVENT_BYTES`.
 * Usage collectors and usage counters are not part of 1.0.
 */

/** Entry of `manifest.contributes.telemetryEvents`. Owned by `telemetry`. */
export interface TelemetryEventTypeDeclaration {
  eventType: string;
  /** EBT schema of the event payload, as plain data. */
  schema: Record<string, unknown>;
}

/** Largest serialized `data` of 1 event the host accepts. */
export const TELEMETRY_MAX_EVENT_BYTES = 64 * 1024;

/** Body of `POST /v1/telemetry@1/reportEvent`. */
export interface TelemetryReportEventRequest {
  eventType: string;
  data: Record<string, unknown>;
}

export interface TelemetryReportEventResponse {
  ok: true;
}
