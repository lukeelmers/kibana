/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { JsonValue, None } from '../types';
import type { Unsubscribe } from './live';
import { defineModule } from '../types';

/**
 * browser.uiSettings@1. Implemented as `UiSettingsModuleV1` with an async `get(key)`. Only keys the
 * manifest lists in `uiSettings` are readable. Any other key resolves with `undefined`.
 *
 * This is the hardest sync-to-async case in the browser catalog: `uiSettings.get` is synchronous
 * today and 52 plugins call it during render (date formats, timezone, default index, dark mode).
 * Making every read async puts loading states into formatters and table cells. So the async `get`
 * that 1.0 implements does not by itself replace those call sites. Each one needs a code change.
 *
 * Proposed for 1.1: a synchronous `peek(key)` for manifest-declared keys, which the host preloads
 * before mount, plus `subscribe` for changes. That is the same pattern as `theme.get()` and
 * `theme.subscribe()`. The synchronous read replacements are listed on `peek`, so they count as
 * specified rather than implemented.
 */

export interface BrowserUiSettingsContributions {
  /** Manifest `uiSettings`: keys the UI reads. Implemented. */
  uiSettings: string[];
}

export interface BrowserUiSettingsHostCalls {
  /**
   * Current value of a declared setting. Asynchronous.
   *
   * Replaces `type.IUiSettingsClient.get` (33 plugins) and `core.setup.uiSettings.get` (13 plugins)
   * where the caller can await. Synchronous render-time reads go to `peek`.
   */
  get(key: string): Promise<JsonValue | undefined>;
  /**
   * Proposed 1.1. Current value of a declared setting, synchronous, from the value the host loaded
   * before mount.
   *
   * Replaces `core.start.uiSettings.get` (52 plugins) and `core.start.settings.client.get`
   * (15 plugins).
   */
  peek(key: string): JsonValue | undefined;
  /**
   * Proposed 1.1. Writes user settings. Replaces `core.start.settings.client.set` (6 plugins) and
   * `type.IUiSettingsClient.set` (4 plugins).
   */
  set(changes: Record<string, JsonValue>): Promise<void>;
}

export interface BrowserUiSettingsLive {
  /**
   * Proposed 1.1. Calls back with the new value of a declared setting. Replaces
   * `core.start.settings.client.get$` (16 plugins), `core.start.uiSettings.get$` (5 plugins) and
   * `core.start.settings.globalClient.get$` (5 plugins).
   */
  subscribe(key: string, callback: (value: JsonValue | undefined) => void): Unsubscribe;
}

export const BROWSER_UI_SETTINGS_MODULE = defineModule<
  BrowserUiSettingsHostCalls & BrowserUiSettingsLive,
  None,
  BrowserUiSettingsContributions
>({
  name: 'browser.uiSettings',
  side: 'browser',
  version: '1.0',
  status: 'implemented',
  kinds: ['manifest', 'host_calls', 'local_lib'],
  owner: '@elastic/kibana-core',
  description: 'Async reads of declared settings; proposed sync peek and subscriptions.',
  contributions: {
    uiSettings: {
      summary: 'Settings keys the UI reads.',
      replaces: [],
      since: '1.0',
    },
  },
  hostCalls: {
    get: {
      summary: 'Value of a declared setting (async).',
      replaces: [
        { api: 'type.IUiSettingsClient.get', plugins: 33 },
        { api: 'core.setup.uiSettings.get', plugins: 13 },
      ],
      since: '1.0',
      scope: 'request',
    },
    peek: {
      summary: 'Value of a declared setting (sync).',
      replaces: [
        { api: 'core.start.uiSettings.get', plugins: 52 },
        { api: 'core.start.settings.client.get', plugins: 15 },
      ],
      since: '1.1',
      status: 'specified',
      scope: 'request',
    },
    set: {
      summary: 'Write user settings.',
      replaces: [
        { api: 'core.start.settings.client.set', plugins: 6 },
        { api: 'type.IUiSettingsClient.set', plugins: 4 },
      ],
      since: '1.1',
      status: 'specified',
      scope: 'request',
    },
    subscribe: {
      summary: 'Subscribe to a declared setting.',
      replaces: [
        { api: 'core.start.settings.client.get$', plugins: 16 },
        { api: 'core.start.uiSettings.get$', plugins: 5 },
        { api: 'core.start.settings.globalClient.get$', plugins: 5 },
      ],
      since: '1.1',
      status: 'specified',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    { api: 'core.start.settings.client', plugins: 13, how: 'The module itself.' },
    {
      api: 'core.start.settings.globalClient.get',
      plugins: 5,
      how: 'Proposed 1.1: global keys in the manifest list, read with peek.',
      status: 'specified',
    },
  ],
  omitted: [{ api: 'core.start.uiSettings.isDeclared', plugins: 3, reason: 'Long tail.' }],
});
