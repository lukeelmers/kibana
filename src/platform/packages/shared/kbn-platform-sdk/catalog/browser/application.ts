/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { LicenseSnapshot } from '../../src/modules/licensing';
import type { JsonValue, None } from '../types';
import type { LiveElement, LiveHistory, Unmount } from './live';
import { defineModule } from '../types';

/**
 * browser.application@1: registering apps as data, mounting them, navigation and capabilities.
 * `navigation@1` and `capabilities@1` are being implemented in the browser SDK package; app
 * registration from manifest data and the mount context are specified here.
 *
 * The mount context is the answer to synchronous reads. Today plugins read capabilities,
 * `uiSettings.get`, `getUrlForApp`, the active space and the license synchronously during render
 * (94, 52, 64, 27 and 22 plugins). Turning each into a promise would force a loading state into
 * every component that reads them. Instead the host preloads a snapshot of exactly what the
 * manifest declares and passes it at mount as data; the runtime answers synchronous reads from it
 * and keeps it current through subscriptions. Only values that cannot be known at mount (another
 * user's profile, a setting the manifest did not declare) are async host calls.
 */

export interface AppDeclaration {
  id: string;
  title: string;
  category?: 'kibana' | 'enterpriseSearch' | 'observability' | 'security' | 'management';
  euiIconType?: string;
  order?: number;
  appRoute?: string;
  keywords?: string[];
  visibleIn?: Array<'globalSearch' | 'sideNav' | 'kibanaOverview' | 'projectNav'>;
  deepLinks?: Array<{ id: string; title: string; path: string; keywords?: string[] }>;
  /** Capability that must be true for the app to be visible, e.g. `myPlugin.show`. */
  capability?: string;
}

export interface ApplicationContributions {
  /** Owned by `browser.application`. Core registry. */
  apps: AppDeclaration[];
}

export type CapabilitiesWire = Record<string, Record<string, boolean | Record<string, boolean>>>;

/** Everything a mounted app can read synchronously. Plain data, delivered at mount. */
export interface MountContext {
  appId: string;
  appBasePath: string;
  basePath: string;
  serverBasePath: string;
  publicBaseUrl?: string;
  spaceId?: string;
  locale: string;
  capabilities: CapabilitiesWire;
  /** Values of the advanced settings the manifest declares under `reads.uiSettings`. */
  uiSettings: Record<string, JsonValue>;
  /** Values of the feature flags the manifest declares. */
  featureFlags: Record<string, JsonValue>;
  license?: LicenseSnapshot;
  user?: { username: string; profileUid?: string };
  theme: { darkMode: boolean; name: string };
  chromeStyle: 'classic' | 'project';
  /** Routes of every app, so `getUrlForApp` stays a local synchronous helper. */
  appRoutes: Record<string, string>;
  kibanaVersion: string;
  buildFlavor: 'traditional' | 'serverless';
}

export interface BrowserApplicationHostCalls {
  /**
   * Navigates within Kibana without a reload.
   *
   * Replaces `core.start.application.navigateToApp` (67 plugins).
   */
  navigateToApp(params: { appId: string; path?: string; openInNewTab?: boolean }): Promise<void>;
  /**
   * Navigates to a URL, in-app when it belongs to a Kibana app.
   *
   * Replaces `core.start.application.navigateToUrl` (53 plugins). 1.1.
   */
  navigateToUrl(params: { url: string }): Promise<void>;
  /**
   * Fresh capabilities (the mount context holds the snapshot).
   *
   * Replaces `core.start.application.capabilities` (94 plugins) for reads after a change.
   */
  getCapabilities(params: Record<string, never>): Promise<{ capabilities: CapabilitiesWire }>;
}

/** Live members: the mount entry point and the objects it receives. */
export interface BrowserApplicationLive {
  /**
   * The app's mount entry, defined by the remote bundle (`defineRemoteApp`). Receives the mount
   * context as data and the element and history as live objects.
   *
   * Replaces the `mount` of apps registered with `core.setup.application.register` (59 plugins),
   * and its parameters `core.appMount.element` (53 plugins) and `core.appMount.history`
   * (60 plugins).
   */
  mount(params: { context: MountContext; element: LiveElement; history: LiveHistory }): Unmount;
}

export const BROWSER_APPLICATION_MODULE = defineModule<
  BrowserApplicationHostCalls & BrowserApplicationLive,
  None,
  ApplicationContributions
>({
  name: 'browser.application',
  side: 'browser',
  version: '1.0',
  status: 'being_implemented',
  kinds: ['manifest', 'host_calls', 'callbacks', 'local_lib'],
  owner: '@elastic/kibana-core',
  description:
    'Apps as manifest data, a mount entry with a data snapshot, navigation and capabilities.',
  contributions: {
    apps: {
      summary: 'App declarations (title, icon, route, deep links).',
      replaces: [{ api: 'core.setup.application.register', plugins: 59 }],
      since: '1.0',
    },
  },
  hostCalls: {
    navigateToApp: {
      summary: 'Navigate to an app.',
      replaces: [{ api: 'core.start.application.navigateToApp', plugins: 67 }],
      since: '1.0',
      scope: 'request',
    },
    navigateToUrl: {
      summary: 'Navigate to a URL.',
      replaces: [{ api: 'core.start.application.navigateToUrl', plugins: 53 }],
      since: '1.1',
      scope: 'request',
    },
    getCapabilities: {
      summary: 'Fresh capabilities.',
      replaces: [{ api: 'core.start.application.capabilities', plugins: 94 }],
      since: '1.0',
      scope: 'request',
    },
    mount: {
      summary: 'Mount entry of a remote app (live element and history).',
      replaces: [
        { api: 'core.setup.application.register', plugins: 59 },
        { api: 'core.appMount.element', plugins: 53 },
        { api: 'core.appMount.history', plugins: 60 },
      ],
      since: '1.0',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    {
      api: 'core.start.application.getUrlForApp',
      plugins: 64,
      how: 'Local helper over mountContext.appRoutes and basePath; stays synchronous.',
    },
    {
      api: 'core.start.application.currentAppId$',
      plugins: 23,
      how: 'mountContext.appId; the app is mounted only while current.',
    },
    { api: 'core.appMount.history.listen', plugins: 8, how: 'Live history object.' },
    { api: 'core.appMount.history.location', plugins: 7, how: 'Live history object.' },
    { api: 'core.appMount.history.createHref', plugins: 6, how: 'Live history object.' },
    {
      api: 'core.appMount.theme$',
      plugins: 9,
      how: 'mountContext.theme plus browser.theme subscription.',
    },
  ],
  omitted: [
    {
      api: 'core.appMount.setHeaderActionMenu',
      plugins: 12,
      reason:
        'Takes a MountPoint; follows the overlays redesign (host renders a slot the remote mounts into).',
    },
    {
      api: 'core.appMount.onAppLeave',
      plugins: 7,
      reason:
        'A synchronous callback asked on navigation; 1.1 candidate as a declared "confirm on leave" flag the app toggles.',
    },
    {
      api: 'core.start.application.applications$',
      plugins: 8,
      reason: 'Observable of every app; mountContext.appRoutes covers the common use.',
    },
  ],
});
