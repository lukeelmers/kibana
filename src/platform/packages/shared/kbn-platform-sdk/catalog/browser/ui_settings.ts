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
 * browser.uiSettings@1. Being implemented as `uiSettings@1` with an async `get(key)`.
 *
 * This is the hardest sync-to-async case in the browser catalog: `uiSettings.get` is synchronous
 * today and 52 plugins call it during render (date formats, timezone, default index, dark mode).
 * Making every read async would put loading states into formatters and table cells.
 *
 * Specified answer: the manifest lists the settings the UI reads (`reads.uiSettings`), the host
 * preloads them into `MountContext.uiSettings`, and the runtime serves synchronous reads from
 * there and updates them through `subscribe`. Reading an undeclared key synchronously throws in
 * development and returns the default in production; `get` (async) reads any key.
 */

export interface UiSettingsReadDeclaration {
  /** Settings the UI reads synchronously. */
  uiSettings: string[];
}

export interface BrowserUiSettingsContributions {
  /** Owned by `browser.uiSettings`. */
  reads: UiSettingsReadDeclaration;
}

export interface BrowserUiSettingsHostCalls {
  /**
   * Current values of any settings.
   *
   * Replaces `core.start.uiSettings.get` (52 plugins), `type.IUiSettingsClient.get` (33 plugins),
   * `core.start.settings.client.get` (15 plugins) and `core.setup.uiSettings.get` (13 plugins)
   * for keys not preloaded.
   */
  get(params: {
    keys: string[];
    scope?: 'namespace' | 'global';
  }): Promise<{ values: Record<string, JsonValue> }>;
  /**
   * Writes user settings. Replaces `core.start.settings.client.set` (6 plugins) and
   * `type.IUiSettingsClient.set` (4 plugins). 1.1.
   */
  set(params: { changes: Record<string, JsonValue> }): Promise<void>;
}

export interface BrowserUiSettingsLive {
  /**
   * Calls back with new values of declared settings. Replaces `core.start.settings.client.get$`
   * (16 plugins), `core.start.uiSettings.get$` (5 plugins) and
   * `core.start.settings.globalClient.get$` (5 plugins).
   */
  subscribe(params: {
    keys: string[];
    onChange: (values: Record<string, JsonValue>) => void;
  }): Unsubscribe;
}

export const BROWSER_UI_SETTINGS_MODULE = defineModule<
  BrowserUiSettingsHostCalls & BrowserUiSettingsLive,
  None,
  BrowserUiSettingsContributions
>({
  name: 'browser.uiSettings',
  side: 'browser',
  version: '1.0',
  status: 'being_implemented',
  kinds: ['manifest', 'host_calls', 'local_lib'],
  owner: '@elastic/kibana-core',
  description:
    'Declared settings preloaded for synchronous reads, async get for the rest, subscriptions.',
  contributions: {
    reads: {
      summary: 'Settings the UI reads synchronously.',
      replaces: [],
      since: '1.0',
    },
  },
  hostCalls: {
    get: {
      summary: 'Current values of settings.',
      replaces: [
        { api: 'core.start.uiSettings.get', plugins: 52 },
        { api: 'type.IUiSettingsClient.get', plugins: 33 },
        { api: 'core.start.settings.client.get', plugins: 15 },
        { api: 'core.setup.uiSettings.get', plugins: 13 },
      ],
      since: '1.0',
      scope: 'request',
    },
    set: {
      summary: 'Write user settings.',
      replaces: [
        { api: 'core.start.settings.client.set', plugins: 6 },
        { api: 'type.IUiSettingsClient.set', plugins: 4 },
      ],
      since: '1.1',
      scope: 'request',
    },
    subscribe: {
      summary: 'Subscribe to declared settings.',
      replaces: [
        { api: 'core.start.settings.client.get$', plugins: 16 },
        { api: 'core.start.uiSettings.get$', plugins: 5 },
        { api: 'core.start.settings.globalClient.get$', plugins: 5 },
      ],
      since: '1.0',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    { api: 'core.start.settings.client', plugins: 13, how: 'The module itself.' },
    { api: 'core.start.settings.globalClient.get', plugins: 5, how: "get with scope: 'global'." },
  ],
  omitted: [{ api: 'core.start.uiSettings.isDeclared', plugins: 3, reason: 'Long tail.' }],
});
