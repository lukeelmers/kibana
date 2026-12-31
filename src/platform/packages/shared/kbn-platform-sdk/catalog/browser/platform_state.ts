/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * Browser modules for platform state that the UI reads: license, feature flags, active space and
 * user profiles. All 4 follow the mount context rule: the value is in `MountContext` for
 * synchronous reads, an Observable becomes `subscribe`, and on-demand reads are async host calls.
 */

import type { LicenseSnapshot } from '../../src/modules/licensing';
import type { JsonValue, None } from '../types';
import type { Unsubscribe } from './live';
import { defineModule } from '../types';

// ---------------------------------------------------------------------------
// browser.licensing@1
// ---------------------------------------------------------------------------

export interface BrowserLicensingHostCalls {
  /** Replaces `plugin.licensing.start.getLicense` (8 plugins). */
  getLicense(params: Record<string, never>): Promise<{ license: LicenseSnapshot }>;
}

export interface BrowserLicensingLive {
  /**
   * Replaces `plugin.licensing.start.license$` (22 plugins) and `plugin.licensing.setup.license$`
   * (7 plugins).
   */
  subscribe(params: { onChange: (license: LicenseSnapshot) => void }): Unsubscribe;
}

export const BROWSER_LICENSING_MODULE = defineModule<
  BrowserLicensingHostCalls & BrowserLicensingLive,
  None,
  None
>({
  name: 'browser.licensing',
  side: 'browser',
  version: '1.0',
  status: 'specified',
  kinds: ['host_calls'],
  owner: '@elastic/kibana-core',
  description: 'License snapshot in the mount context, a read and a subscription.',
  contributions: {},
  hostCalls: {
    getLicense: {
      summary: 'Current license.',
      replaces: [{ api: 'plugin.licensing.start.getLicense', plugins: 8 }],
      since: '1.0',
      scope: 'request',
    },
    subscribe: {
      summary: 'License changes.',
      replaces: [
        { api: 'plugin.licensing.start.license$', plugins: 22 },
        { api: 'plugin.licensing.setup.license$', plugins: 7 },
      ],
      since: '1.0',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    { api: 'plugin.licensing.start.license$.subscribe', plugins: 15, how: 'subscribe.' },
  ],
  omitted: [],
});

// ---------------------------------------------------------------------------
// browser.featureFlags@1
// ---------------------------------------------------------------------------

export interface BrowserFeatureFlagsLive {
  /**
   * Replaces `core.start.featureFlags.getBooleanValue$` (24 plugins) and the hook
   * `core.start.featureFlags.useBooleanValue` (14 plugins), which the runtime rebuilds on this.
   */
  subscribe(params: {
    keys: string[];
    onChange: (values: Record<string, JsonValue>) => void;
  }): Unsubscribe;
}

export const BROWSER_FEATURE_FLAGS_MODULE = defineModule<BrowserFeatureFlagsLive, None, None>({
  name: 'browser.featureFlags',
  side: 'browser',
  version: '1.0',
  status: 'specified',
  kinds: ['host_calls', 'local_lib'],
  owner: '@elastic/kibana-core',
  description: 'Declared flags in the mount context and a subscription.',
  contributions: {},
  hostCalls: {
    subscribe: {
      summary: 'Flag changes.',
      replaces: [
        { api: 'core.start.featureFlags.getBooleanValue$', plugins: 24 },
        { api: 'core.start.featureFlags.useBooleanValue', plugins: 14 },
      ],
      since: '1.0',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  omitted: [],
  notes: [
    'Flags are declared in the server manifest (featureFlags@1); the same declaration feeds the mount context.',
  ],
});

// ---------------------------------------------------------------------------
// browser.spaces@1
// ---------------------------------------------------------------------------

export interface BrowserSpacesHostCalls {
  /** Replaces `plugin.spaces.start.getActiveSpace` (27 plugins). */
  getActiveSpace(params: Record<string, never>): Promise<{
    space: {
      id: string;
      name: string;
      color?: string;
      initials?: string;
      solution?: string;
      disabledFeatures: string[];
    };
  }>;
}

export const BROWSER_SPACES_MODULE = defineModule<BrowserSpacesHostCalls, None, None>({
  name: 'browser.spaces',
  side: 'browser',
  version: '1.0',
  status: 'specified',
  kinds: ['host_calls'],
  owner: '@elastic/kibana-security',
  description: 'Active space; the id is in the mount context.',
  contributions: {},
  hostCalls: {
    getActiveSpace: {
      summary: 'Active space.',
      replaces: [{ api: 'plugin.spaces.start.getActiveSpace', plugins: 27 }],
      since: '1.0',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    {
      api: 'plugin.spaces.start.getActiveSpace$',
      plugins: 8,
      how: 'A space change reloads the page, so the mount context value is current.',
    },
  ],
  omitted: [
    {
      api: 'plugin.spaces.start.ui.components',
      plugins: 10,
      reason:
        'Shared React components (space selector, avatars); remotes bundle them or wait for a component contract.',
    },
  ],
});

// ---------------------------------------------------------------------------
// browser.identity@1
// ---------------------------------------------------------------------------

export interface BrowserIdentityHostCalls {
  /** Replaces `core.start.security.authc.getCurrentUser` (14 plugins). */
  getCurrentUser(params: Record<string, never>): Promise<{
    user: {
      username: string;
      roles: string[];
      full_name?: string | null;
      email?: string | null;
      profile_uid?: string;
    } | null;
  }>;
  /** Replaces `core.start.userProfile.bulkGet` (7 plugins). */
  bulkGetUserProfiles(params: { uids: string[]; dataPath?: string }): Promise<{
    profiles: Array<{
      uid: string;
      user: { username: string; full_name?: string; email?: string };
      data?: Record<string, JsonValue>;
    }>;
  }>;
}

export const BROWSER_IDENTITY_MODULE = defineModule<BrowserIdentityHostCalls, None, None>({
  name: 'browser.identity',
  side: 'browser',
  version: '1.0',
  status: 'specified',
  kinds: ['host_calls'],
  owner: '@elastic/kibana-security',
  description: 'Current user and user profiles.',
  contributions: {},
  hostCalls: {
    getCurrentUser: {
      summary: 'Current user.',
      replaces: [{ api: 'core.start.security.authc.getCurrentUser', plugins: 14 }],
      since: '1.0',
      scope: 'request',
    },
    bulkGetUserProfiles: {
      summary: 'User profiles by uid.',
      replaces: [{ api: 'core.start.userProfile.bulkGet', plugins: 7 }],
      since: '1.0',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  omitted: [
    {
      api: 'core.start.userProfile.getCurrent',
      plugins: 4,
      reason: 'bulkGetUserProfiles with mountContext.user.profileUid.',
    },
  ],
});
