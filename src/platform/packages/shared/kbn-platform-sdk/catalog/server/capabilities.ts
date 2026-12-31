/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { JsonObject, JsonValue } from '../types';
import { defineModule } from '../types';

/**
 * capabilities@1
 *
 * Providers become data. Most of the 20 `registerProvider` call sites return a constant object;
 * a few compute it from config (advanced settings) or from another registry (features), and those
 * declare every key and adjust values with a switcher. Switchers become a callback, because they decide per request (license, user, space). Kibana
 * resolves capabilities on every page load and every `resolveCapabilities` call, so the switcher
 * callback is on a hot path. The declaration lists the capability paths a switcher may change, and
 * the host calls only the switchers whose paths the caller asked for (`capabilityPath` today).
 * Each switcher result can be cached for the request.
 */

export interface CapabilitySwitcherDeclaration {
  id: string;
  /** Paths the switcher may change, e.g. `['catalogue.*', 'management.insightsAndAlerting.*']`. */
  capabilityPaths: string[];
}

export interface CapabilitiesContributions {
  /** Owned by `capabilities`. Default capabilities, merged by the host. Core registry. */
  capabilities: JsonObject;
  /** Owned by `capabilities`. Core registry. */
  capabilitySwitchers: CapabilitySwitcherDeclaration[];
}

export type CapabilitiesWire = Record<string, Record<string, boolean | Record<string, boolean>>>;

export interface SwitchCapabilitiesInput {
  switcherId: string;
  /** Capabilities resolved so far, restricted to the declared paths. */
  capabilities: CapabilitiesWire;
  /** `true` on anonymous pages (`useDefaultCapabilities` today). */
  useDefaultCapabilities: boolean;
}

export interface CapabilitiesCallbacks {
  /**
   * Returns changes to capabilities for the request. Request scope.
   *
   * Replaces the switcher passed to `core.setup.capabilities.registerSwitcher` (8 plugins).
   */
  switchCapabilities(
    input: SwitchCapabilitiesInput
  ): Promise<{ changes: Record<string, JsonValue> }>;
}

export interface CapabilitiesHostCalls {
  /**
   * Resolves capabilities for the scope's user and space.
   *
   * Replaces `core.start.capabilities.resolveCapabilities` (9 plugins).
   */
  resolveCapabilities(params: { capabilityPath: string | string[] }): Promise<{
    capabilities: CapabilitiesWire;
  }>;
}

export const CAPABILITIES_MODULE = defineModule<
  CapabilitiesHostCalls,
  CapabilitiesCallbacks,
  CapabilitiesContributions
>({
  name: 'capabilities',
  side: 'server',
  version: '1.0',
  status: 'specified',
  kinds: ['manifest', 'callbacks', 'host_calls'],
  owner: '@elastic/kibana-core',
  description: 'Default capabilities as data, switchers by callback, resolution as a host call.',
  contributions: {
    capabilities: {
      summary: 'Default capabilities.',
      replaces: [{ api: 'core.setup.capabilities.registerProvider', plugins: 20 }],
      since: '1.0',
    },
    capabilitySwitchers: {
      summary: 'Switchers with the paths they may change.',
      replaces: [{ api: 'core.setup.capabilities.registerSwitcher', plugins: 8 }],
      since: '1.0',
    },
  },
  callbacks: {
    switchCapabilities: {
      summary: 'Change capabilities for 1 request.',
      replaces: [{ api: 'core.setup.capabilities.registerSwitcher', plugins: 8 }],
      since: '1.0',
      scope: 'request',
    },
  },
  hostCalls: {
    resolveCapabilities: {
      summary: 'Resolve capabilities for the scope.',
      replaces: [{ api: 'core.start.capabilities.resolveCapabilities', plugins: 9 }],
      since: '1.0',
      scope: 'request',
    },
  },
  permissions: [],
  omitted: [],
  notes: [
    'A switcher callback adds a round trip to page loads that ask for its paths. Switchers that only check the license should become declarative (minimumLicense on a capability path) in 1.1.',
  ],
});
