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
 * browser.http@1. Implemented in `@kbn/platform-sdk-browser` (`src/modules.ts`, `HttpModuleV1`) on
 * the remote UI branch. The shapes below are the implemented ones: positional arguments, as on the
 * same page they cost nothing. `fetch` takes any method, so `PUT`, `DELETE` and `PATCH` callers use
 * `fetch` with `method` in 1.0. Rejections are `PlatformSdkError`s with `code` from the HTTP status,
 * `statusCode` and the parsed body in `details.body`.
 */

export type BrowserHttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';

export interface BrowserHttpOptions {
  method?: BrowserHttpMethod;
  /** Query string parameters. `undefined` values are dropped. */
  query?: Record<string, string | number | boolean | undefined>;
  /** Request body, serialized as JSON. */
  body?: JsonValue;
  /** Only `accept` and `content-type`. Anything else rejects with `bad_request`. */
  headers?: Record<string, string>;
  /** `elastic-api-version` for versioned routes. */
  version?: string;
}

type NoMethodOrBody = Omit<BrowserHttpOptions, 'method' | 'body'>;

export interface BrowserHttpHostCalls {
  /**
   * Calls a Kibana route relative to the base path and resolves with the parsed JSON body.
   *
   * Replaces `core.start.http.fetch` (23 plugins), and with `method` set `core.start.http.put`
   * (45 plugins), `core.start.http.delete` (40 plugins) and `core.start.http.patch` (13 plugins).
   */
  fetch(path: string, options?: BrowserHttpOptions): Promise<JsonValue>;
  /**
   * `fetch` with `GET`.
   *
   * Replaces `core.start.http.get` (87 plugins).
   */
  get(path: string, options?: NoMethodOrBody): Promise<JsonValue>;
  /**
   * `fetch` with `POST`.
   *
   * Replaces `core.start.http.post` (86 plugins).
   */
  post(path: string, body?: JsonValue, options?: NoMethodOrBody): Promise<JsonValue>;
  /**
   * Prefixes a path with the Kibana base path. Synchronous.
   *
   * Replaces `core.start.http.basePath.prepend` (60 plugins) and `core.setup.http.basePath.prepend`
   * (7 plugins).
   */
  prependBasePath(path: string): string;
}

export const BROWSER_HTTP_MODULE = defineModule<BrowserHttpHostCalls, None, None>({
  name: 'browser.http',
  side: 'browser',
  version: '1.0',
  status: 'implemented',
  kinds: ['host_calls', 'local_lib'],
  owner: '@elastic/kibana-core',
  description: "HTTP client to Kibana routes (the plugin's own and platform routes).",
  contributions: {},
  hostCalls: {
    fetch: {
      summary: 'Call a Kibana route with any method.',
      replaces: [
        { api: 'core.start.http.fetch', plugins: 23 },
        { api: 'core.start.http.put', plugins: 45 },
        { api: 'core.start.http.delete', plugins: 40 },
        { api: 'core.start.http.patch', plugins: 13 },
      ],
      since: '1.0',
      scope: 'request',
    },
    get: {
      summary: 'GET a Kibana route.',
      replaces: [{ api: 'core.start.http.get', plugins: 87 }],
      since: '1.0',
      scope: 'request',
    },
    post: {
      summary: 'POST to a Kibana route.',
      replaces: [{ api: 'core.start.http.post', plugins: 86 }],
      since: '1.0',
      scope: 'request',
    },
    prependBasePath: {
      summary: 'Prefix a path with the base path.',
      replaces: [
        { api: 'core.start.http.basePath.prepend', plugins: 60 },
        { api: 'core.setup.http.basePath.prepend', plugins: 7 },
      ],
      since: '1.0',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    {
      api: 'core.start.http.basePath.get',
      plugins: 24,
      how: "prependBasePath('') returns the base path.",
    },
    { api: 'core.setup.http.basePath.get', plugins: 9, how: "prependBasePath('')." },
    {
      api: 'core.start.http.basePath.serverBasePath',
      plugins: 12,
      how: 'Proposed 1.1 data member serverBasePath.',
      status: 'specified',
    },
    {
      api: 'core.start.http.anonymousPaths.isAnonymous',
      plugins: 8,
      how: 'Proposed 1.1 data member isAnonymous.',
      status: 'specified',
    },
    {
      api: 'core.start.http.basePath.publicBaseUrl',
      plugins: 7,
      how: 'Proposed 1.1 data member publicBaseUrl.',
      status: 'specified',
    },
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
