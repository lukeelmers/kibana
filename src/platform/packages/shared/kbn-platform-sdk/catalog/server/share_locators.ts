/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { JsonObject, JsonSchemaObject } from '../types';
import { defineModule } from '../types';

/**
 * share.locators@1 (redesign)
 *
 * Today a locator is a class instance registered with `share.url.locators.create(definition)`:
 * `getLocation(params)` is plugin code that returns `{ app, path, state }`, and consumers get a
 * `LocatorPublic` object with `getUrl`, `getRedirectUrl`, `navigate` and `useUrl`. Both sides hold
 * functions, so the audit classifies locators `needs_redesign`.
 *
 * Redesign:
 * - Declaring a locator is data. Most `getLocation` functions build a path from params with string
 *   concatenation and rison or query encoding. A declaration with a path template and an encoding
 *   per parameter covers them; the host evaluates it in Kibana, in process, with no round trip.
 * - A locator that needs code declares `custom: true` and implements the `getLocation` callback.
 *   The host calls it when a consumer resolves the locator (server side) and caches results per
 *   params within a request. Browser consumers call the server through the same path, so a custom
 *   locator costs a round trip in the browser; template locators do not.
 * - Resolving a locator is a host call returning `{ app, path, state }` or a URL string.
 *
 * Before (observability alerts locator, server/common code):
 *
 *     plugins.share.url.locators.create(new AlertsLocatorDefinition());
 *     // getLocation({ alertId, kuery, rangeFrom, ... }) builds '/alerts/<id>' or
 *     // '/alerts?_a=(kuery:...,rangeFrom:...)' with rison and query encoding
 *
 * After (manifest):
 *
 *     "locators": [{
 *       "id": "ALERTS_LOCATOR", "app": "observability",
 *       "variants": [
 *         { "when": ["alertId"], "pathTemplate": "/alerts/{alertId}" },
 *         { "pathTemplate": "/alerts", "query": { "_a": { "encoding": "rison",
 *           "from": ["kuery", "rangeFrom", "rangeTo", "status"] } } }
 *       ],
 *       "paramsSchema": { ... }, "defaults": { "rangeFrom": "now-15m", "rangeTo": "now" }
 *     }]
 *
 * Cost to plugin authors: rewrite each `getLocation` as a template (most are under 40 lines and
 * map directly), or keep it as code behind `custom: true`. Locators that read other services inside
 * `getLocation` (uiSettings for default time ranges, data views) use `custom: true`.
 */

/** How 1 query parameter is encoded from params. */
export interface LocatorQueryParam {
  encoding: 'string' | 'rison' | 'json';
  /** Param names that form this query parameter. 1 name encodes the value; several make an object. */
  from: string[];
}

export interface LocatorVariant {
  /** The variant applies when all these params are present. The last variant is the fallback. */
  when?: string[];
  /** Path with `{param}` placeholders, URI-encoded. Relative to the app. */
  pathTemplate: string;
  query?: Record<string, LocatorQueryParam>;
  /** Params copied into history state. */
  state?: string[];
}

export interface LocatorDeclaration {
  id: string;
  app: string;
  paramsSchema: JsonSchemaObject;
  defaults?: JsonObject;
  variants?: LocatorVariant[];
  /** Resolve with the `getLocation` callback instead of variants. */
  custom?: boolean;
}

export interface ShareLocatorsContributions {
  /** Extension point `share.Locator`. */
  locators: LocatorDeclaration[];
}

export interface KibanaLocationWire {
  app: string;
  path: string;
  state: JsonObject;
}

export interface ShareLocatorsCallbacks {
  /**
   * Resolves a custom locator. Any scope; must not depend on the user beyond the scope's space.
   *
   * Replaces `getLocation` of definitions passed to `plugin.share.setup.url.locators` (13 plugins).
   */
  getLocation(input: {
    locatorId: string;
    params: JsonObject;
  }): Promise<{ location: KibanaLocationWire }>;
}

export interface ShareLocatorsHostCalls {
  /**
   * Resolves any locator to a location and a URL in the scope's space.
   *
   * Replaces `plugin.share.start.url.locators` (2 plugins) on the server, for `get(id).getLocation`,
   * `getUrl` and `getRedirectUrl`.
   */
  resolve(params: { locatorId: string; params: JsonObject; absolute?: boolean }): Promise<{
    location: KibanaLocationWire;
    url: string;
    redirectUrl: string;
  }>;
}

export const SHARE_LOCATORS_MODULE = defineModule<
  ShareLocatorsHostCalls,
  ShareLocatorsCallbacks,
  ShareLocatorsContributions
>({
  name: 'share.locators',
  side: 'server',
  version: '1.0',
  status: 'redesign',
  kinds: ['manifest', 'callbacks', 'host_calls'],
  owner: '@elastic/appex-sharedux',
  description:
    'Locators as path templates in the manifest, custom ones by callback; resolve as a host call.',
  contributions: {
    locators: {
      summary: 'Locator declarations with path templates.',
      replaces: [{ api: 'plugin.share.setup.url.locators', plugins: 13 }],
      since: '1.0',
      extensionPoint: 'share.Locator',
      redesign: 'locators',
    },
  },
  callbacks: {
    getLocation: {
      summary: 'Resolve a custom locator.',
      replaces: [{ api: 'plugin.share.setup.url.locators', plugins: 13 }],
      since: '1.0',
      scope: 'any',
      redesign: 'locators',
    },
  },
  hostCalls: {
    resolve: {
      summary: 'Resolve a locator to a location and URL.',
      replaces: [{ api: 'plugin.share.start.url.locators', plugins: 2 }],
      since: '1.0',
      scope: 'any',
      redesign: 'locators',
    },
  },
  permissions: [],
  omitted: [],
});
