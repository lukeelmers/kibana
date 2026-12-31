/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { JsonObject, None } from '../types';
import { defineModule } from '../types';

/**
 * browser.analytics@1. EBT event types as data, events and UI counters as host calls. Reporting
 * is fire and forget today; here it returns a promise the caller may ignore.
 */

export interface BrowserAnalyticsContributions {
  /** Owned by `browser.analytics`. Core registry. */
  ebtEventTypes: Array<{ eventType: string; schema: JsonObject }>;
}

export interface BrowserAnalyticsHostCalls {
  /**
   * Replaces `core.start.analytics.reportEvent` (23 plugins) and `core.setup.analytics.reportEvent`
   * (9 plugins).
   */
  reportEvent(params: { eventType: string; data: JsonObject }): Promise<void>;
  /**
   * Replaces `plugin.usageCollection.setup.reportUiCounter` (28 plugins) and
   * `plugin.usageCollection.start.reportUiCounter` (15 plugins).
   */
  reportUiCounter(params: {
    appName: string;
    type: 'click' | 'loaded' | 'count';
    eventNames: string[];
    count?: number;
  }): Promise<void>;
}

export const BROWSER_ANALYTICS_MODULE = defineModule<
  BrowserAnalyticsHostCalls,
  None,
  BrowserAnalyticsContributions
>({
  name: 'browser.analytics',
  side: 'browser',
  version: '1.0',
  status: 'specified',
  kinds: ['manifest', 'host_calls'],
  owner: '@elastic/kibana-core',
  description: 'EBT event types as data; events and UI counters.',
  contributions: {
    ebtEventTypes: {
      summary: 'EBT event type declarations.',
      replaces: [{ api: 'core.setup.analytics.registerEventType', plugins: 31 }],
      since: '1.0',
    },
  },
  hostCalls: {
    reportEvent: {
      summary: 'Report an EBT event.',
      replaces: [
        { api: 'core.start.analytics.reportEvent', plugins: 23 },
        { api: 'core.setup.analytics.reportEvent', plugins: 9 },
      ],
      since: '1.0',
      scope: 'request',
    },
    reportUiCounter: {
      summary: 'Report a UI counter.',
      replaces: [
        { api: 'plugin.usageCollection.setup.reportUiCounter', plugins: 28 },
        { api: 'plugin.usageCollection.start.reportUiCounter', plugins: 15 },
      ],
      since: '1.0',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  omitted: [
    {
      api: 'plugin.usageCollection.setup.components.ApplicationUsageTrackingProvider',
      plugins: 9,
      reason: 'A React provider; render() can include it in 1.1.',
    },
    {
      api: 'core.setup.analytics.registerContextProvider',
      plugins: 5,
      reason: 'Takes an Observable of context; stays in Kibana.',
    },
  ],
});
