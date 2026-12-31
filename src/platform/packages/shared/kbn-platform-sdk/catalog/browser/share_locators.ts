/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { JsonObject, None } from '../types';
import type { LocatorDeclaration } from '../server/share_locators';
import { defineModule } from '../types';

/**
 * browser.share.locators@1 (redesign)
 *
 * Browser consumers are the larger half of the locator problem: 51 plugins call
 * `share.url.locators.get(id)` and then `navigate`, `getUrl`, `getRedirectUrl` or the `useUrl`
 * hook on the returned object. Producers (33 plugins) register the same definitions as on the
 * server, usually from `common/`.
 *
 * Redesign:
 * - Producers declare locators once, in the manifest (see `server/share_locators.ts`). Template
 *   locators are evaluated in the page by Kibana, with no round trip. Custom locators resolve
 *   through the server callback.
 * - Consumers get 2 async host calls. `navigate` covers the most common use (click handlers).
 *   `getUrl` returns the href.
 * - The hard case is `getUrl` during render for `href` attributes and `useUrl` (a hook that is
 *   already async inside: it sets state when the promise resolves). The runtime keeps a `useUrl`
 *   hook on top of `getUrl`, so hook users see no change. Synchronous `getRedirectUrl` is a pure
 *   function of the locator id, version and params
 *   (`/app/r?l=<id>&v=<version>&lz=<compressed JSON>`, or `p=<JSON>` uncompressed, with the space
 *   prefix), so it stays a local synchronous helper and serves as the `href` while `getUrl`
 *   resolves. About 167 browser files call it.
 * - `navigateSync` (20 files, 15 in alerting_v2) is fire and forget over `navigate`.
 * - When `state:storeInSessionStorage` is on, Kibana writes the declared `hashableState` params to
 *   sessionStorage before it navigates, as `setStateToKbnUrl` does today.
 *
 * Before (ingest pipelines):
 *
 *     const locator = services.share.url.locators.get(INGEST_PIPELINES_APP_LOCATOR);
 *     locator?.navigate({ page: INGEST_PIPELINES_PAGES.EDIT, pipelineId: name });
 *
 * After:
 *
 *     sdk.locators.navigate({ locatorId: INGEST_PIPELINES_APP_LOCATOR,
 *       params: { page: INGEST_PIPELINES_PAGES.EDIT, pipelineId: name } });
 *
 * Cost: mechanical for `navigate` and `useUrl` call sites. Code that passes a `LocatorPublic`
 * object down through props changes to passing the locator id.
 */

export interface BrowserLocatorsContributions {
  /** Same declaration as the server module, read by the page. Extension point `share.Locator`. */
  locators: LocatorDeclaration[];
}

export interface BrowserLocatorsHostCalls {
  /**
   * Navigates to a locator's location.
   *
   * Replaces `plugin.share.start.url.locators` (51 plugins) for `get(id).navigate`.
   */
  navigate(params: { locatorId: string; params: JsonObject; replace?: boolean }): Promise<void>;
  /**
   * Resolves a locator to a URL.
   *
   * Replaces `plugin.share.start.url.locators` (51 plugins) for `get(id).getUrl` and `useUrl`.
   */
  getUrl(params: {
    locatorId: string;
    params: JsonObject;
    absolute?: boolean;
  }): Promise<{ url: string }>;
}

export const BROWSER_SHARE_LOCATORS_MODULE = defineModule<
  BrowserLocatorsHostCalls,
  None,
  BrowserLocatorsContributions
>({
  name: 'browser.share.locators',
  side: 'browser',
  version: '1.0',
  status: 'redesign',
  kinds: ['manifest', 'host_calls', 'local_lib'],
  owner: '@elastic/appex-sharedux',
  description: 'Locators declared once in the manifest; navigate and getUrl as host calls.',
  contributions: {
    locators: {
      summary: 'Locator declarations.',
      replaces: [{ api: 'plugin.share.setup.url.locators', plugins: 33 }],
      since: '1.0',
      extensionPoint: 'share.Locator',
      redesign: 'locators',
    },
  },
  hostCalls: {
    navigate: {
      summary: 'Navigate to a locator.',
      replaces: [{ api: 'plugin.share.start.url.locators', plugins: 51 }],
      since: '1.0',
      scope: 'request',
      redesign: 'locators',
    },
    getUrl: {
      summary: 'Resolve a locator URL.',
      replaces: [{ api: 'plugin.share.start.url.locators', plugins: 51 }],
      since: '1.0',
      scope: 'request',
      redesign: 'locators',
    },
  },
  callbacks: {},
  permissions: [],
  omitted: [
    {
      api: 'plugin.share.start.url',
      plugins: 10,
      reason: 'Short URLs and the URL service object; 1.1 candidate for short URL creation.',
    },
    {
      api: 'plugin.share.start.toggleShareContextMenu',
      plugins: 6,
      reason: 'Opens a React menu owned by share; follows the overlays redesign.',
    },
  ],
});
