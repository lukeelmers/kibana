/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { JsonValue, None } from '../types';
import { defineModule } from '../types';

/**
 * browser.http@1. Being implemented in `@kbn/platform-sdk-browser` (remote UI branch) as `http@1`
 * with `fetch`, `get`, `post` and `prependBasePath`. This entry restates it and specifies the
 * `1.1` additions that usage asks for (`put`, `delete`, `patch`).
 *
 * Base path helpers are local: the base path and space are in the mount context.
 */

export type BrowserHttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';

export interface BrowserHttpRequest {
  path: string;
  method?: BrowserHttpMethod;
  query?: Record<string, string | number | boolean | undefined>;
  body?: JsonValue;
  headers?: Record<string, string>;
  /** `elastic-api-version` for versioned routes. */
  version?: string;
}

export interface BrowserHttpHostCalls {
  /**
   * Calls a Kibana route relative to the base path and resolves with the parsed JSON body.
   * Rejections carry `status` and `body`.
   *
   * Replaces `core.start.http.fetch` (23 plugins), `core.start.http.get` (87 plugins) and
   * `core.start.http.post` (86 plugins).
   */
  fetch(params: BrowserHttpRequest): Promise<JsonValue>;
  /**
   * `fetch` with `PUT`, `DELETE` or `PATCH` (1.1; `fetch` already accepts them).
   *
   * Replaces `core.start.http.put` (45 plugins), `core.start.http.delete` (40 plugins) and
   * `core.start.http.patch` (13 plugins).
   */
  send(params: BrowserHttpRequest & { method: 'PUT' | 'DELETE' | 'PATCH' }): Promise<JsonValue>;
}

export const BROWSER_HTTP_MODULE = defineModule<BrowserHttpHostCalls, None, None>({
  name: 'browser.http',
  side: 'browser',
  version: '1.0',
  status: 'being_implemented',
  kinds: ['host_calls', 'local_lib'],
  owner: '@elastic/kibana-core',
  description: "HTTP client to Kibana routes (the plugin's own and platform routes).",
  contributions: {},
  hostCalls: {
    fetch: {
      summary: 'Call a Kibana route.',
      replaces: [
        { api: 'core.start.http.fetch', plugins: 23 },
        { api: 'core.start.http.get', plugins: 87 },
        { api: 'core.start.http.post', plugins: 86 },
      ],
      since: '1.0',
      scope: 'request',
    },
    send: {
      summary: 'PUT, DELETE or PATCH a Kibana route.',
      replaces: [
        { api: 'core.start.http.put', plugins: 45 },
        { api: 'core.start.http.delete', plugins: 40 },
        { api: 'core.start.http.patch', plugins: 13 },
      ],
      since: '1.1',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    {
      api: 'core.start.http.basePath.prepend',
      plugins: 60,
      how: 'Local helper over mount context basePath (prependBasePath).',
    },
    { api: 'core.start.http.basePath.get', plugins: 24, how: 'Mount context basePath.' },
    {
      api: 'core.start.http.basePath.serverBasePath',
      plugins: 12,
      how: 'Mount context serverBasePath.',
    },
    { api: 'core.setup.http.basePath.get', plugins: 9, how: 'Mount context basePath.' },
    {
      api: 'core.start.http.anonymousPaths.isAnonymous',
      plugins: 8,
      how: 'Mount context anonymous flag.',
    },
    {
      api: 'core.start.http.basePath.publicBaseUrl',
      plugins: 7,
      how: 'Mount context publicBaseUrl.',
    },
    { api: 'core.setup.http.basePath.prepend', plugins: 7, how: 'Local helper.' },
  ],
  omitted: [
    {
      api: 'core.start.http.addLoadingCountSource',
      plugins: 2,
      reason: 'Takes an Observable; the host shows loading for its own fetches.',
    },
    {
      api: 'core.setup.http.intercept',
      plugins: 2,
      reason: 'Global interceptors affect every plugin; stay in Kibana.',
    },
  ],
});
