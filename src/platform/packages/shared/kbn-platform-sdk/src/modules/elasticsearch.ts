/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * elasticsearch@1 (1.1)
 *
 * The wire contract is 1 generic operation, `elasticsearch_v1_request`: the plugin describes an
 * Elasticsearch HTTP request and the host executes it with the scoped (current user) or internal
 * cluster client. This is `proxy` mode. The user's credentials never leave Kibana.
 *
 * - `as: currentUser` needs a request scope. In a background scope it fails with `not_available`.
 * - `as: internalUser` needs the `elasticsearch.internalUser` permission in the manifest (and, for a
 *   plugin without a Kibana plugin shell, in the operator's allowlist). It runs as the Kibana system
 *   user, which is PoC-grade: the target design is a restricted credential owned by the plugin.
 * - `as: taskUser` (1.1) needs a background scope opened for a task run whose instance has
 *   credentials (`scope.task.hasCredentials`). It runs with the API key Task Manager keeps for the
 *   task. Elsewhere it fails with `not_available`.
 *
 * `direct` mode is specified and not implemented: Kibana would grant the plugin a short-lived
 * Elasticsearch credential for the scope and the plugin would call Elasticsearch itself.
 *
 * Language runtimes expose their usual client on top of the operation. The Node runtime gives an
 * `@elastic/elasticsearch` client whose connection sends every request through the host, so
 * existing call sites such as `client.ingest.simulate(...)` stay unchanged.
 */

/**
 * Who the request runs as. `currentUser` requires a request scope, `taskUser` (1.1) a task scope
 * with credentials.
 */
export type ElasticsearchPrincipal = 'currentUser' | 'internalUser' | 'taskUser';

/** Tells the plugin how to reach Elasticsearch in a scope. */
export type ElasticsearchAccess =
  | { mode: 'proxy' }
  | {
      /** Specified, not implemented in protocol 1. */
      mode: 'direct';
      /** Elasticsearch URL the plugin may call. */
      url: string;
      /** Value of the `Authorization` header to send (e.g. `ApiKey <base64>`), valid for the scope. */
      authorization: string;
      /** Epoch millis after which the credential is invalid. */
      expiresAt: number;
    };

/** Body of `POST /v1/elasticsearch@1/request`. */
export interface ElasticsearchRequest {
  as: ElasticsearchPrincipal;
  method: (typeof ELASTICSEARCH_METHODS)[number];
  /** Path including the leading slash, e.g. `/_ingest/pipeline/_simulate`. */
  path: string;
  /** Query parameters. Values are strings, numbers or booleans; the host sends them as strings. */
  querystring?: Record<string, string | number | boolean>;
  /** JSON request body. */
  body?: unknown;
  /** Request body for NDJSON endpoints (e.g. `_bulk`, `_msearch`): 1 JSON value per line. */
  bulkBody?: unknown[];
  /**
   * elasticsearch 1.2. Cross-project search routing for `currentUser` and `taskUser` requests, as
   * core's `asScoped(request, { projectRouting })`. Effective only on CPS-enabled serverless
   * projects; elsewhere Kibana drops it. `internalUser` requests are always origin only.
   */
  projectRouting?: ElasticsearchProjectRouting;
  /**
   * elasticsearch 1.2. Run as Kibana's internal user with the scope's user (`currentUser`) or the
   * task's API key (`taskUser`) as secondary authorization, as core's `asSecondaryAuthUser`. Needs
   * the `elasticsearch.internalUser` permission.
   */
  secondaryAuth?: boolean;
}

/** `space`: the routing configured for the request's space. `expression`: a raw expression. */
export type ElasticsearchProjectRouting = { mode: 'space' } | { mode: 'expression'; value: string };

/**
 * Response of `elasticsearch_v1_request`. Any HTTP response from Elasticsearch, including 4xx and 5xx,
 * is returned here with HTTP status 200 so the plugin sees exactly what Elasticsearch answered.
 * Transport failures (no connection, timeout) are returned as an error envelope with code
 * `upstream_error` or `timeout`.
 */
export const ELASTICSEARCH_RESPONSE_HEADERS = [
  'content-type',
  'warning',
  'x-elastic-product',
] as const;

export const ELASTICSEARCH_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'PATCH'] as const;

export interface ElasticsearchResponse {
  statusCode: number;
  /** Only these response headers are returned: `content-type`, `warning`, `x-elastic-product`. */
  headers: Record<string, string>;
  /** Parsed JSON body, or a string when the body is not JSON. Absent for HEAD. */
  body?: unknown;
}

export interface ElasticsearchModule {
  /** The raw operation. */
  request(request: ElasticsearchRequest): Promise<ElasticsearchResponse>;
}
