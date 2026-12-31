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
 * eventLog@1
 *
 * Writing events to the event log, used by plugins that own rule types, connectors and tasks.
 * Providers and actions are declared as data; events are a host call. Timing (`startTiming`,
 * `stopTiming`) is a local helper that fills `event.start`, `event.end` and `event.duration`.
 */

export interface EventLogContributions {
  /** Owned by `eventLog`. Extension point `eventLog.Provider`. */
  eventLogProviders: Array<{ provider: string; actions: string[] }>;
}

export interface EventLogHostCalls {
  /**
   * Writes events. Kibana adds `kibana.server_uuid`, `@timestamp` when absent, and the space.
   *
   * Replaces `type.IEventLogger.logEvent` (5 plugins) on loggers from
   * `plugin.eventLog.setup.getLogger` (7 plugins).
   */
  logEvents(params: { events: JsonObject[] }): Promise<void>;
  /**
   * The event log index pattern, for plugins that query it through elasticsearch@1.
   *
   * Replaces `plugin.eventLog.setup.getIndexPattern` (6 plugins).
   */
  getIndexPattern(params: Record<string, never>): Promise<{ indexPattern: string }>;
}

export const EVENT_LOG_MODULE = defineModule<EventLogHostCalls, None, EventLogContributions>({
  name: 'eventLog',
  side: 'server',
  version: '1.0',
  status: 'specified',
  kinds: ['manifest', 'host_calls', 'local_lib'],
  owner: '@elastic/response-ops',
  description: 'Event log providers as data; write events and read the index pattern.',
  contributions: {
    eventLogProviders: {
      summary: 'Event log providers and their actions.',
      replaces: [{ api: 'plugin.eventLog.setup.registerProviderActions', plugins: 6 }],
      since: '1.0',
      extensionPoint: 'eventLog.Provider',
    },
  },
  hostCalls: {
    logEvents: {
      summary: 'Write events.',
      replaces: [
        { api: 'type.IEventLogger.logEvent', plugins: 5 },
        { api: 'plugin.eventLog.setup.getLogger', plugins: 7 },
      ],
      since: '1.0',
      scope: 'any',
    },
    getIndexPattern: {
      summary: 'Event log index pattern.',
      replaces: [{ api: 'plugin.eventLog.setup.getIndexPattern', plugins: 6 }],
      since: '1.0',
      scope: 'any',
    },
  },
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    { api: 'type.IEventLogger.startTiming', plugins: 2, how: 'Local helper.' },
    { api: 'type.IEventLogger.stopTiming', plugins: 2, how: 'Local helper.' },
  ],
  omitted: [
    {
      api: 'plugin.eventLog.start.getClient',
      plugins: 3,
      reason: 'Event log queries with saved object authorization. 1.1 candidate.',
    },
    {
      api: 'plugin.eventLog.setup.registerSavedObjectProvider',
      plugins: 2,
      reason: 'Registers a function that resolves saved objects; stays in-process.',
    },
  ],
});
