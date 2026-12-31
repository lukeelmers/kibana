/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * telemetry@1. Being implemented on the PoC branch by another stream; brief proposal.
 *
 * Usage collectors are declared as data (type, schema) and fetched by callback in a background
 * scope when the telemetry snapshot is built. EBT event types are declared as data; events and
 * usage counters are host calls.
 */

import type { JsonObject } from '../types';
import { defineModule } from '../types';

export interface UsageCollectorDeclaration {
  type: string;
  /** The `schema` object usage collectors pass today (telemetry schema format). */
  schema: JsonObject;
}

export interface EbtEventTypeDeclaration {
  eventType: string;
  schema: JsonObject;
}

export interface TelemetryContributions {
  /** Owned by `telemetry`. Extension point `usageCollection.Collector`. */
  usageCollectors: UsageCollectorDeclaration[];
  /** Owned by `telemetry`. Core registry. */
  ebtEventTypes: EbtEventTypeDeclaration[];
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
  reportEvent(params: { eventType: string; data: JsonObject }): Promise<void>;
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
  status: 'being_implemented',
  kinds: ['manifest', 'callbacks', 'host_calls'],
  owner: '@elastic/kibana-core',
  description: 'Usage collectors (fetch callback), usage counters and EBT events.',
  contributions: {
    usageCollectors: {
      summary: 'Usage collector declarations.',
      replaces: [
        { api: 'plugin.usageCollection.setup.makeUsageCollector', plugins: 43 },
        { api: 'plugin.usageCollection.setup.registerCollector', plugins: 43 },
      ],
      since: '1.0',
      extensionPoint: 'usageCollection.Collector',
    },
    ebtEventTypes: {
      summary: 'EBT event type declarations.',
      replaces: [{ api: 'core.setup.analytics.registerEventType', plugins: 31 }],
      since: '1.0',
    },
    usageCounters: {
      summary: 'Usage counter domains.',
      replaces: [{ api: 'plugin.usageCollection.setup.createUsageCounter', plugins: 23 }],
      since: '1.0',
    },
  },
  callbacks: {
    fetchUsage: {
      summary: 'Return the usage of 1 collector.',
      replaces: [
        { api: 'plugin.usageCollection.setup.makeUsageCollector', plugins: 43 },
        { api: 'plugin.usageCollection.setup.registerCollector', plugins: 43 },
      ],
      since: '1.0',
      scope: 'background',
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
      since: '1.0',
      scope: 'any',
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
