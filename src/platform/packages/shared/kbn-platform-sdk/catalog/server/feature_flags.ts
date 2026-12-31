/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * featureFlags@1. Being implemented on the PoC branch by another stream; brief proposal.
 *
 * Observables become a snapshot plus an event: the plugin declares the flags it reads, the host
 * puts their values in every scope envelope (like the license), and plugins that list
 * `featureFlags.changed` get new values when they change. A host call reads on demand.
 */

import type { JsonValue } from '../types';
import { defineModule } from '../types';

export interface FeatureFlagDeclaration {
  key: string;
  type: 'boolean' | 'string' | 'number';
  fallback: boolean | string | number;
}

export interface FeatureFlagsContributions {
  /** Owned by `featureFlags`. The flags whose values ride in every scope envelope. */
  featureFlags: FeatureFlagDeclaration[];
}

export interface FeatureFlagsHostCalls {
  /**
   * Current values of declared flags.
   *
   * Replaces `core.start.featureFlags.getBooleanValue$` (18 plugins),
   * `core.requestContext.featureFlags.getBooleanValue` (8 plugins) and
   * `core.start.featureFlags.getStringValue$` (2 plugins).
   */
  getValues(params: { keys: string[] }): Promise<{ values: Record<string, JsonValue> }>;
}

export const FEATURE_FLAGS_MODULE = defineModule<
  FeatureFlagsHostCalls,
  Record<never, never>,
  FeatureFlagsContributions
>({
  name: 'featureFlags',
  side: 'server',
  version: '1.0',
  status: 'being_implemented',
  kinds: ['manifest', 'host_calls', 'events'],
  owner: '@elastic/kibana-core',
  description: 'Declared feature flags: snapshot in every scope, a host call and a change event.',
  contributions: {
    featureFlags: {
      summary: 'Flags the plugin reads.',
      replaces: [],
      since: '1.0',
    },
  },
  hostCalls: {
    getValues: {
      summary: 'Current values of declared flags.',
      replaces: [
        { api: 'core.start.featureFlags.getBooleanValue$', plugins: 18 },
        { api: 'core.requestContext.featureFlags.getBooleanValue', plugins: 8 },
        { api: 'core.start.featureFlags.getStringValue$', plugins: 2 },
      ],
      since: '1.0',
      scope: 'any',
    },
  },
  callbacks: {},
  permissions: [],
  events: ['featureFlags.changed'],
  omitted: [],
});
