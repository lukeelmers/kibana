/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { CallbackEnvelope } from '../protocol';

/**
 * http.routes@1
 *
 * Registration is data: every route is declared in `manifest.contributes.routes` and the host
 * registers it with Kibana's router at setup, with the declared security configuration, without
 * running plugin code. Execution is a callback: for each matching request the host opens a request
 * scope and calls `http_routes_v1_invoke` with the route id.
 *
 * Protocol 1 carries JSON bodies only. Streaming, multipart and binary bodies are not supported.
 */

export type RouteMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

export type RouteAccess = 'public' | 'internal';

/** A privilege name, e.g. `manage_ingest_pipelines` or a Kibana API privilege. */
export type Privilege = string;

export interface PrivilegeSet {
  anyRequired?: Array<Privilege | { allOf: Privilege[] }>;
  allRequired?: Array<Privilege | { anyOf: Privilege[] }>;
}

/** Same shape as Kibana's `RouteSecurity`, as plain data. */
export interface RouteSecurity {
  authz:
    | { requiredPrivileges: Array<Privilege | PrivilegeSet> }
    | { enabled: false; reason: string };
  authc?: { enabled: true } | { enabled: 'minimal' | 'optional' | false; reason: string };
}

/** JSON Schema (draft 2020-12) as plain data. */
export type JsonSchema = Record<string, unknown>;

export interface RouteDeclaration {
  /** Stable id used to dispatch the callback. Unique within the plugin. */
  id: string;
  method: RouteMethod;
  /** Kibana route path, e.g. `/api/my_plugin/{id}`. */
  path: string;
  /** Defaults to `internal` for paths under `/internal`, `public` otherwise (Kibana's rule). */
  access?: RouteAccess;
  security: RouteSecurity;
  /**
   * Versions for Kibana's versioned router (e.g. `["2023-10-31"]` or `["1"]`). When set, the host
   * registers a versioned route and passes the resolved version as `request.apiVersion`.
   */
  versions?: string[];
  options?: {
    /**
     * Route timeouts in milliseconds, as in Kibana. `idleSocket` also sets the callback deadline for
     * this route (otherwise the host's `callbackTimeout`).
     */
    timeout?: { payload?: number; idleSocket?: number };
    /**
     * Maximum end user request body size in bytes, as in Kibana. Also raises the host API body limit
     * for host calls made in this route's scopes.
     */
    body?: { maxBytes?: number };
    xsrfRequired?: boolean;
    tags?: string[];
    summary?: string;
    description?: string;
  };
  /**
   * Optional JSON Schemas describing params, query and body. Documentation only in protocol 1
   * (e.g. for OpenAPI generation); the host does not enforce them. Validation runs in the plugin.
   */
  schemas?: { params?: JsonSchema; query?: JsonSchema; body?: JsonSchema; response?: JsonSchema };
  /**
   * http.routes 1.1. When true, Kibana validates params, query and body against `schemas` (a JSON
   * Schema subset, see `ROUTE_SCHEMA_KEYWORDS`) before calling the plugin, and answers an invalid
   * request with `400` itself. When false or absent, `schemas` are documentation and the plugin
   * validates its own input.
   */
  hostValidation?: boolean;
}

/**
 * Request headers the host forwards to the plugin, lower-cased. Every other header is dropped,
 * including `authorization`, `cookie`, `x-client-authentication`, `es-secondary-authorization`,
 * `proxy-*` and hop-by-hop headers.
 */
export const FORWARDED_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'content-type',
  'elastic-api-version',
  'if-modified-since',
  'if-none-match',
  'kbn-version',
  'kbn-xsrf',
  'referer',
  'traceparent',
  'tracestate',
  'user-agent',
  'x-elastic-internal-origin',
  'x-opaque-id',
] as const;

/**
 * Response headers a plugin may set, lower-cased. Others (e.g. `set-cookie`, CSP and CORS headers,
 * `content-length`, hop-by-hop headers) are dropped by the host and logged at debug level.
 * `location` is kept only on 201 and 3xx responses and only when it is a relative path (`/...`).
 */
export const ALLOWED_RESPONSE_HEADERS = [
  'cache-control',
  'content-disposition',
  'content-language',
  'content-type',
  'etag',
  'expires',
  'last-modified',
  'location',
  'pragma',
  // Lets a plugin pass a rate limit or maintenance hint (429, 503) on to the end user.
  'retry-after',
  'vary',
  'warning',
] as const;

/** The request as the plugin sees it. */
export interface SdkRequest {
  method: RouteMethod;
  /** Path as received, without the space prefix and without the query string. */
  path: string;
  /** Path parameters, always strings. */
  params: Record<string, string>;
  /**
   * Query parameters as parsed by Kibana: a value is a string, or an array of strings when the key
   * repeats. Validation runs in the plugin.
   */
  query: Record<string, string | string[]>;
  /** Parsed JSON body, or `null` when there is none. */
  body: unknown;
  /** Only `FORWARDED_REQUEST_HEADERS`, lower-cased. A repeated header is an array. */
  headers: Record<string, string | string[]>;
  /** Resolved version for versioned routes. */
  apiVersion?: string;
}

/** The response the plugin returns. */
export interface SdkResponse {
  /** 200-299, 304, 3xx with a relative `location`, or 400-599. Anything else becomes a 500. */
  statusCode: number;
  /**
   * JSON body. For status >= 400 use `{ message, attributes? }` or a string, which Kibana renders
   * as its usual `{ statusCode, error, message, attributes? }` error body.
   */
  body?: unknown;
  /** Only `ALLOWED_RESPONSE_HEADERS` are kept. */
  headers?: Record<string, string | string[]>;
}

/** Body of `POST /v1/http.routes@1/invoke`. The envelope carries a request scope. */
export interface HttpRoutesInvokeRequest extends CallbackEnvelope {
  routeId: string;
  request: SdkRequest;
}

export interface HttpRoutesInvokeResponse {
  response: SdkResponse;
}

/** Error body for status >= 400, matching Kibana's `ResponseError` object form. */
export interface SdkErrorResponseBody {
  message: string;
  attributes?: Record<string, unknown>;
}

interface ResponseOptions {
  body?: unknown;
  headers?: Record<string, string | string[]>;
}

interface ErrorResponseOptions {
  body?: string | SdkErrorResponseBody;
  headers?: Record<string, string | string[]>;
}

/** Local helper with the same names as Kibana's response factory. Returns plain data. */
export interface ResponseFactory {
  ok(options?: ResponseOptions): SdkResponse;
  accepted(options?: ResponseOptions): SdkResponse;
  noContent(options?: { headers?: Record<string, string | string[]> }): SdkResponse;
  badRequest(options?: ErrorResponseOptions): SdkResponse;
  unauthorized(options?: ErrorResponseOptions): SdkResponse;
  forbidden(options?: ErrorResponseOptions): SdkResponse;
  notFound(options?: ErrorResponseOptions): SdkResponse;
  conflict(options?: ErrorResponseOptions): SdkResponse;
  customError(options: ErrorResponseOptions & { statusCode: number }): SdkResponse;
  custom(options: ResponseOptions & { statusCode: number }): SdkResponse;
}

const DEFAULT_ERROR_MESSAGES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
};

function errorResponse(statusCode: number, options: ErrorResponseOptions = {}): SdkResponse {
  return {
    statusCode,
    body: options.body ?? DEFAULT_ERROR_MESSAGES[statusCode] ?? 'Error',
    ...(options.headers ? { headers: options.headers } : {}),
  };
}

function successResponse(statusCode: number, options: ResponseOptions = {}): SdkResponse {
  return {
    statusCode,
    ...(options.body !== undefined ? { body: options.body } : {}),
    ...(options.headers ? { headers: options.headers } : {}),
  };
}

export const responseFactory: ResponseFactory = {
  ok: (options) => successResponse(200, options),
  accepted: (options) => successResponse(202, options),
  noContent: (options) => successResponse(204, { headers: options?.headers }),
  badRequest: (options) => errorResponse(400, options),
  unauthorized: (options) => errorResponse(401, options),
  forbidden: (options) => errorResponse(403, options),
  notFound: (options) => errorResponse(404, options),
  conflict: (options) => errorResponse(409, options),
  customError: ({ statusCode, ...options }) => errorResponse(statusCode, options),
  custom: ({ statusCode, ...options }) => successResponse(statusCode, options),
};
