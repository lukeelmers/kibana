/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { None } from '../types';
import type { LiveElement, LiveReactNode, Unmount, Unsubscribe } from './live';
import { defineModule } from '../types';

/**
 * browser.rendering@1, browser.theme@1 and browser.i18n@1. Implemented as `RenderingModuleV1`,
 * `ThemeModuleV1` and `I18nModuleV1` in `@kbn/platform-sdk-browser` (`src/modules.ts`).
 *
 * `rendering.addContext(node)` (48 plugins) wraps a React tree in Kibana's providers (EUI theme,
 * i18n, error boundary, analytics context, user profile, execution context) and returns a new
 * React element the plugin then renders itself with `ReactDOM.render`. It needs React identity
 * between the plugin and Kibana and hands a live element back. The audit classifies it
 * `needs_redesign`.
 *
 * Redesign: invert the call. The plugin asks the host to render into an element:
 * `render(node, element)` returns an unmount function. The host wraps the node in its
 * providers and owns the React root. This still passes a live React node (same page, shared React
 * through the shared dependency allowlist), but it removes the returned element and the plugin's
 * own `ReactDOM.render`, so the provider set can change in Kibana without a plugin release.
 *
 * Before (watcher):
 *
 *     render(rendering.addContext(<KibanaContextProvider services={...}><App/></KibanaContextProvider>), element);
 *     return () => unmountComponentAtNode(element);
 *
 * After:
 *
 *     return sdk.rendering.render(<KibanaContextProvider services={...}><App/></KibanaContextProvider>, element);
 *
 * Cost: 1 to 3 lines per call site. The plugin stops importing react-dom for its root. Plugins
 * that render several roots (flyouts, portals into other plugins' DOM) call `render` per root.
 * Iframe or worker isolation would need a different contract (the host renders a declared UI
 * schema or the remote renders into its own document); this redesign does not get there.
 */

export interface ThemeWire {
  darkMode: boolean;
  /** Name of the EUI theme, e.g. `borealis`. */
  name: string;
}

export interface BrowserRenderingLive {
  /**
   * Renders a React node into an element inside Kibana's providers. Returns an unmount function.
   *
   * Replaces `core.start.rendering.addContext` (48 plugins).
   */
  render(node: LiveReactNode, element: LiveElement): Unmount;
}

export const BROWSER_RENDERING_MODULE = defineModule<BrowserRenderingLive, None, None>({
  name: 'browser.rendering',
  side: 'browser',
  version: '1.0',
  status: 'implemented',
  kinds: ['host_calls', 'local_lib'],
  owner: '@elastic/appex-sharedux',
  description: "Render into Kibana's providers (inverted addContext).",
  contributions: {},
  hostCalls: {
    render: {
      summary: "Render a React node inside Kibana's providers.",
      replaces: [{ api: 'core.start.rendering.addContext', plugins: 48 }],
      since: '1.0',
      scope: 'request',
      redesign: 'renderingAddContext',
    },
  },
  callbacks: {},
  permissions: [],
  omitted: [],
});

export interface BrowserThemeHostCalls {
  /**
   * The current theme, synchronous.
   *
   * Replaces `core.start.theme.getTheme` (8 plugins).
   */
  get(): ThemeWire;
}

export interface BrowserThemeLive {
  /**
   * Calls back with the theme now and on every change. Returns an unsubscribe function.
   *
   * Replaces `core.start.theme.theme$` (9 plugins) and `core.setup.theme.theme$` (4 plugins).
   */
  subscribe(callback: (theme: ThemeWire) => void): Unsubscribe;
}

export const BROWSER_THEME_MODULE = defineModule<
  BrowserThemeHostCalls & BrowserThemeLive,
  None,
  None
>({
  name: 'browser.theme',
  side: 'browser',
  version: '1.0',
  status: 'implemented',
  kinds: ['host_calls'],
  owner: '@elastic/appex-sharedux',
  description: 'The current theme and its changes.',
  contributions: {},
  hostCalls: {
    get: {
      summary: 'Current theme.',
      replaces: [{ api: 'core.start.theme.getTheme', plugins: 8 }],
      since: '1.0',
      scope: 'request',
    },
    subscribe: {
      summary: 'Theme now and on change.',
      replaces: [
        { api: 'core.start.theme.theme$', plugins: 9 },
        { api: 'core.setup.theme.theme$', plugins: 4 },
      ],
      since: '1.0',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  omitted: [],
});

export interface BrowserI18nHostCalls {
  /** The locale Kibana is rendered in, e.g. `en` or `ja-JP`. Translating is up to the remote. */
  locale: string;
}

export const BROWSER_I18N_MODULE = defineModule<BrowserI18nHostCalls, None, None>({
  name: 'browser.i18n',
  side: 'browser',
  version: '1.0',
  status: 'implemented',
  kinds: ['host_calls'],
  owner: '@elastic/kibana-core',
  description: 'The locale Kibana is rendered in.',
  contributions: {},
  hostCalls: {
    locale: {
      summary: 'Current locale.',
      replaces: [],
      since: '1.0',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    {
      api: 'core.start.i18n.Context',
      plugins: 8,
      how: 'Provided by rendering.render; the remote bundles @kbn/i18n-react and reads i18n.locale.',
    },
  ],
  omitted: [],
});
