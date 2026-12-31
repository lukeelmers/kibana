/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * telemetry@1. Implemented on the PoC branch (`kibana-split-poc` 632c41f97152,
 * `src/modules/telemetry.ts`): EBT event types declared as data (`telemetryEvents`) and
 * `reportEvent`. Usage collectors (declared as data, fetched by callback when the snapshot is
 * built) and usage counters are planned there and specified here (`status: 'specified'`).
 */

import type { JsonObject } from '../types';
import { defineModule } from '../types';

export interface UsageCollectorDeclaration {
  type: string;
  /** The `schema` object usage collectors pass today (telemetry schema format). */
  schema: JsonObject;
}

/** Entry of `manifest.contributes.telemetryEvents` (implemented). */
export interface TelemetryEventTypeDeclaration {
  eventType: string;
  /** EBT schema of the event payload, as plain data. */
  schema: JsonObject;
}

export interface TelemetryContributions {
  /** Owned by `telemetry`. Extension point `usageCollection.Collector`. */
  usageCollectors: UsageCollectorDeclaration[];
  /** Owned by `telemetry`. Core registry. Implemented. */
  telemetryEvents: TelemetryEventTypeDeclaration[];
  /** Owned by `telemetry`. Usage counter domains the plugin increments. */
  usageCounters: Array<{ domainId: string }>;
}

export interface TelemetryCallbacks {
  /**
   * Returns the usage of 1 collector. Background scope; Elasticsearch as the internal user needs
   * the `elasticsearch.internalUser` permission as usual.
   *
   * Replaces the `fetch` of collectors created with
   * `plugin.usageCollection.setup.makeUsageCollector` (43 plugins) and registered with
   * `plugin.usageCollection.setup.registerCollector` (43 plugins).
   */
  fetchUsage(input: { type: string }): Promise<{ usage: JsonObject }>;
}

export interface TelemetryHostCalls {
  /**
   * Reports 1 EBT event of a declared type.
   *
   * Replaces `core.setup.analytics.reportEvent` (20 plugins) and
   * `core.start.analytics.reportEvent` (13 plugins).
   */
  reportEvent(params: { eventType: string; data: JsonObject }): Promise<{ ok: true }>;
  /**
   * Increments a usage counter of a declared domain.
   *
   * Replaces `plugin.usageCollection.setup.createUsageCounter` (23 plugins).
   */
  incrementCounter(params: {
    domainId: string;
    counterName: string;
    counterType?: string;
    incrementBy?: number;
  }): Promise<void>;
}

export const TELEMETRY_MODULE = defineModule<
  TelemetryHostCalls,
  TelemetryCallbacks,
  TelemetryContributions
>({
  name: 'telemetry',
  side: 'server',
  version: '1.0',
  status: 'implemented',
  kinds: ['manifest', 'callbacks', 'host_calls'],
  owner: '@elastic/kibana-core',
  description:
    'EBT event types as data and reportEvent; usage collectors (fetch callback) and counters specified.',
  contributions: {
    usageCollectors: {
      summary: 'Usage collector declarations.',
      replaces: [
        { api: 'plugin.usageCollection.setup.makeUsageCollector', plugins: 43 },
        { api: 'plugin.usageCollection.setup.registerCollector', plugins: 43 },
      ],
      since: '1.1',
      extensionPoint: 'usageCollection.Collector',
      status: 'specified',
    },
    telemetryEvents: {
      summary: 'EBT event type declarations.',
      replaces: [{ api: 'core.setup.analytics.registerEventType', plugins: 31 }],
      since: '1.0',
    },
    usageCounters: {
      summary: 'Usage counter domains.',
      replaces: [{ api: 'plugin.usageCollection.setup.createUsageCounter', plugins: 23 }],
      since: '1.1',
      status: 'specified',
    },
  },
  callbacks: {
    fetchUsage: {
      summary: 'Return the usage of 1 collector.',
      replaces: [
        { api: 'plugin.usageCollection.setup.makeUsageCollector', plugins: 43 },
        { api: 'plugin.usageCollection.setup.registerCollector', plugins: 43 },
      ],
      since: '1.1',
      scope: 'background',
      status: 'specified',
    },
  },
  hostCalls: {
    reportEvent: {
      summary: 'Report 1 EBT event.',
      replaces: [
        { api: 'core.setup.analytics.reportEvent', plugins: 20 },
        { api: 'core.start.analytics.reportEvent', plugins: 13 },
      ],
      since: '1.0',
      scope: 'any',
    },
    incrementCounter: {
      summary: 'Increment a usage counter.',
      replaces: [{ api: 'plugin.usageCollection.setup.createUsageCounter', plugins: 23 }],
      since: '1.1',
      scope: 'any',
      status: 'specified',
    },
  },
  permissions: [],
  omitted: [
    {
      api: 'plugin.telemetry.start.isOptedIn$',
      plugins: 4,
      reason: '1.1 candidate as a host info field plus event.',
    },
    {
      api: 'plugin.usageCollection.setup.makeStatsCollector',
      plugins: 2,
      reason: 'Stats collectors feed monitoring; stay in Kibana.',
    },
  ],
});
