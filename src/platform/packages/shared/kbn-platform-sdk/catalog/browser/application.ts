/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { None } from '../types';
import type { LiveElement, LiveHistory, Unmount } from './live';
import { defineModule } from '../types';

/**
 * browser.application@1: the app a remote contributes, its mount entry and navigation.
 * Implemented on the remote UI branch in `@kbn/platform-sdk-browser`: the manifest's
 * `contributes.app` (`src/manifest.ts`), `RemoteApp.mount(sdk, { element, history })`
 * (`src/remote_app.ts`) and `NavigationModuleV1` (`src/modules.ts`).
 *
 * Synchronous reads. Today plugins read capabilities, `uiSettings.get`, `getUrlForApp`, the active
 * space and the license synchronously during render (94, 52, 64, 27 and 22 plugins). The
 * implementation answers each with a synchronous module method over a value the host already
 * holds: `capabilities.get()`, `navigation.getUrlForApp()`, `theme.get()` and `i18n.locale`. The
 * remote gets the SDK object for its `needs` as the first argument of `mount`. There is no separate
 * mount context object. `uiSettings.get` is asynchronous in 1.0 (see `browser/ui_settings.ts`).
 */

/** `contributes.app` of the remote manifest. 1 app per remote. */
export interface AppDeclaration {
  id: string;
  title: string;
  category?: 'kibana' | 'enterpriseSearch' | 'observability' | 'security' | 'management';
  euiIconType?: string;
  order?: number;
  visibleIn?: Array<
    'globalSearch' | 'classicSideNav' | 'projectSideNav' | 'home' | 'kibanaOverview'
  >;
  /** Proposed 1.1. Not in the implemented manifest. */
  keywords?: string[];
  /** Proposed 1.1. */
  deepLinks?: Array<{ id: string; title: string; path: string; keywords?: string[] }>;
  /** Proposed 1.1. Capability that must be true for the app to be visible, e.g. `myPlugin.show`. */
  capability?: string;
}

export interface ApplicationContributions {
  /** `contributes.app`. Core registry. */
  app: AppDeclaration;
}

export interface BrowserApplicationHostCalls {
  /** The remote app's own base path, e.g. `/s/my-space/app/helloRemote`. */
  appBasePath: string;
  /**
   * Navigates within Kibana without a reload.
   *
   * Replaces `core.start.application.navigateToApp` (67 plugins).
   */
  navigateToApp(appId: string, options?: { path?: string }): Promise<void>;
  /**
   * URL of an app, synchronous.
   *
   * Replaces `core.start.application.getUrlForApp` (64 plugins).
   */
  getUrlForApp(appId: string, options?: { path?: string; absolute?: boolean }): string;
  /**
   * Proposed 1.1. Navigates to a URL, in-app when it belongs to a Kibana app.
   *
   * Replaces `core.start.application.navigateToUrl` (53 plugins).
   */
  navigateToUrl(url: string): Promise<void>;
}

/** Live members: the mount entry point and the objects it receives. */
export interface BrowserApplicationLive {
  /**
   * The app's mount entry, defined by the remote bundle (`defineRemoteApp`). Receives the SDK object
   * for the manifest's `needs`, and the element and history as live objects. Returns, or resolves
   * with, an unmount function.
   *
   * Replaces the `mount` of apps registered with `core.setup.application.register` (59 plugins),
   * and its parameters `core.appMount.element` (53 plugins) and `core.appMount.history`
   * (60 plugins).
   */
  mount(sdk: object, params: { element: LiveElement; history: LiveHistory }): Unmount;
}

export const BROWSER_APPLICATION_MODULE = defineModule<
  BrowserApplicationHostCalls & BrowserApplicationLive,
  None,
  ApplicationContributions
>({
  name: 'browser.application',
  side: 'browser',
  version: '1.0',
  status: 'implemented',
  kinds: ['manifest', 'host_calls', 'callbacks'],
  owner: '@elastic/kibana-core',
  description: 'The app a remote contributes, its mount entry and navigation.',
  contributions: {
    app: {
      summary: 'App declaration (title, icon, category, visibility).',
      replaces: [{ api: 'core.setup.application.register', plugins: 59 }],
      since: '1.0',
    },
  },
  hostCalls: {
    appBasePath: {
      summary: "The app's base path.",
      replaces: [],
      since: '1.0',
      scope: 'request',
    },
    navigateToApp: {
      summary: 'Navigate to an app.',
      replaces: [{ api: 'core.start.application.navigateToApp', plugins: 67 }],
      since: '1.0',
      scope: 'request',
    },
    getUrlForApp: {
      summary: 'URL of an app.',
      replaces: [{ api: 'core.start.application.getUrlForApp', plugins: 64 }],
      since: '1.0',
      scope: 'request',
    },
    navigateToUrl: {
      summary: 'Navigate to a URL.',
      replaces: [{ api: 'core.start.application.navigateToUrl', plugins: 53 }],
      since: '1.1',
      status: 'specified',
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
      api: 'core.start.application.currentAppId$',
      plugins: 23,
      how: 'The app is mounted only while current; its id is in the manifest.',
    },
    { api: 'core.appMount.history.listen', plugins: 8, how: 'Live history object.' },
    { api: 'core.appMount.history.location', plugins: 7, how: 'Live history object.' },
    { api: 'core.appMount.history.createHref', plugins: 6, how: 'Live history object.' },
    { api: 'core.appMount.theme$', plugins: 9, how: 'browser.theme get and subscribe.' },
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
      reason: 'Observable of every app; getUrlForApp covers the common use.',
    },
  ],
});

export type CapabilitiesWire = Record<string, Record<string, boolean | Record<string, boolean>>>;

export interface BrowserCapabilitiesHostCalls {
  /**
   * A snapshot of the current user's capabilities, synchronous. Implemented as
   * `CapabilitiesModuleV1`.
   *
   * Replaces `core.start.application.capabilities` (94 plugins).
   */
  get(): CapabilitiesWire;
}

export const BROWSER_CAPABILITIES_MODULE = defineModule<BrowserCapabilitiesHostCalls, None, None>({
  name: 'browser.capabilities',
  side: 'browser',
  version: '1.0',
  status: 'implemented',
  kinds: ['host_calls'],
  owner: '@elastic/kibana-core',
  description: "Synchronous snapshot of the current user's capabilities.",
  contributions: {},
  hostCalls: {
    get: {
      summary: 'Capabilities snapshot.',
      replaces: [{ api: 'core.start.application.capabilities', plugins: 94 }],
      since: '1.0',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  omitted: [],
});
