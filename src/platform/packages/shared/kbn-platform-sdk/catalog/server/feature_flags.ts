/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * featureFlags@1. Implemented on the PoC branch (`kibana-split-poc` 632c41f97152,
 * `src/modules/feature_flags.ts`); restated here.
 *
 * The plugin declares the flags it reads with their type and fallback. Kibana evaluates them:
 * `getValue` evaluates 1 declared flag now, in any scope, and plugins that list
 * `featureFlags.changed` in `manifest.events` receive new values (best effort, like every event).
 * Undeclared flags are refused with `forbidden`. Values are not in the scope envelope.
 */

import { defineModule } from '../types';

export interface FeatureFlagDeclaration {
  key: string;
  type: 'boolean' | 'string' | 'number';
  fallback: boolean | string | number;
}

export interface FeatureFlagsContributions {
  /** Owned by `featureFlags`. The flags the plugin may read. */
  featureFlags: FeatureFlagDeclaration[];
}

export type FeatureFlagValue = boolean | string | number;

export interface FeatureFlagsHostCalls {
  /**
   * Current value of 1 declared flag.
   *
   * Replaces `core.start.featureFlags.getBooleanValue$` (18 plugins),
   * `core.requestContext.featureFlags.getBooleanValue` (8 plugins) and
   * `core.start.featureFlags.getStringValue$` (2 plugins).
   */
  getValue(params: { key: string }): Promise<{ key: string; value: FeatureFlagValue }>;
}

export const FEATURE_FLAGS_MODULE = defineModule<
  FeatureFlagsHostCalls,
  Record<never, never>,
  FeatureFlagsContributions
>({
  name: 'featureFlags',
  side: 'server',
  version: '1.0',
  status: 'implemented',
  kinds: ['manifest', 'host_calls', 'events'],
  owner: '@elastic/kibana-core',
  description: 'Declared feature flags evaluated by Kibana: a host call and a change event.',
  contributions: {
    featureFlags: {
      summary: 'Flags the plugin reads.',
      replaces: [],
      since: '1.0',
    },
  },
  hostCalls: {
    getValue: {
      summary: 'Current value of 1 declared flag.',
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
