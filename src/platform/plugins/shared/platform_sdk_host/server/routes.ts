/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type {
  CoreStart,
  IKibanaResponse,
  IRouter,
  KibanaRequest,
  KibanaResponseFactory,
  RequestHandler,
  RouteConfigOptions,
  RouteSecurity,
  RouteValidationFunction,
} from '@kbn/core/server';
import type { Logger } from '@kbn/logging';
import {
  ALLOWED_RESPONSE_HEADERS,
  FORWARDED_REQUEST_HEADERS,
  PlatformSdkError,
  compileRouteSchema,
  type HttpRoutesInvokeRequest,
  type RouteDeclaration,
  type SdkErrorBody,
  type SdkResponse,
} from '@kbn/platform-sdk';
import { isOwnedPath } from './admission';
import type { CallbackFactory } from './callbacks';
import type { RegisteredPlugin } from './registered_plugin';

/** Plugin errors that become a structured response instead of Kibana's generic 500. */
const STRUCTURED_ERROR_CODES = ['unavailable', 'incompatible', 'timeout', 'aborted'];

/** Accepts any value: validation runs in the plugin, with the plugin's own schemas. */
const passThrough: RouteValidationFunction<unknown> = (data, { ok }) => ok(data);

/** Seconds a client should wait before retrying a `503 unavailable` (the reconnect interval). */
const RETRY_AFTER_SECONDS = 1;

/**
 * Validates against a route JSON Schema (http.routes 1.1 `hostValidation`). Core prefixes the
 * message with the namespace and the path it is given, so the problem (`[request body.x]: why`)
 * is handed over as path and reason, and the end user sees the prefix once.
 */
function schemaValidation(schema: unknown, namespace: string): RouteValidationFunction<unknown> {
  const validate = compileRouteSchema(schema, namespace);
  return (data, { ok, badRequest }) => {
    const problem = validate(data ?? (namespace === 'request body' ? null : {}));
    if (!problem) return ok(data);
    const { path, reason } = splitProblem(problem, namespace);
    return badRequest(reason, path);
  };
}

/** `[request body.a.b]: why` to `{ path: ['a', 'b'], reason: 'why' }`. */
export function splitProblem(problem: string, namespace: string) {
  const match = /^\[([^\]]*)\]: ([\s\S]*)$/.exec(problem);
  if (!match) return { path: [], reason: problem };
  const [, at, reason] = match;
  if (at === namespace) return { path: [], reason };
  if (at.startsWith(`${namespace}.`)) {
    return { path: at.slice(namespace.length + 1).split('.'), reason };
  }
  return { path: [], reason: problem };
}

/**
 * Registers the declared routes of a manifest Kibana refused so that they answer `503` with the
 * reason instead of 404. Best effort: only routes with a known method and a path are registered,
 * each answering with `error`, and for a plugin without a shell only under its own paths.
 */
export function registerPlaceholderRoutes(
  router: IRouter,
  manifest: unknown,
  error: SdkErrorBody,
  { remote, logger }: { remote: boolean; logger: Logger }
) {
  const m = manifest as { id?: unknown; contributes?: { routes?: unknown } } | undefined;
  const routes = Array.isArray(m?.contributes?.routes) ? m!.contributes!.routes : [];
  const seen = new Set<string>();
  for (const route of routes as Array<Record<string, unknown>>) {
    const method = route?.method;
    const path = route?.path;
    if (
      typeof method !== 'string' ||
      !['get', 'post', 'put', 'patch', 'delete'].includes(method) ||
      typeof path !== 'string' ||
      !path.startsWith('/') ||
      seen.has(`${method} ${path}`) ||
      (remote && !isOwnedPath(m?.id, path))
    ) {
      continue;
    }
    seen.add(`${method} ${path}`);
    try {
      (router[method as 'post'] as IRouter['post'])(
        {
          path,
          security: {
            authz: {
              enabled: false,
              reason: 'Answers 503: Kibana refused the SDK plugin manifest',
            },
          },
          options: { access: path.startsWith('/internal') ? 'internal' : 'public' },
          validate: false,
        },
        async (_context, _request, response) => errorResponse(response, error)
      );
    } catch (registrationError) {
      logger.debug(
        `could not register ${method} ${path} to answer 503: ${registrationError.message}`
      );
    }
  }
}

export interface RouteDeps {
  callbacks: CallbackFactory;
  getCoreStart(): Promise<CoreStart>;
  requestReadyTimeoutMs: number;
}

/**
 * Registers every route declared in the manifest with `router`, synchronously, from data.
 * The handler opens a request scope, calls the plugin with the envelope and maps its response.
 */
export function registerManifestRoutes(router: IRouter, plugin: RegisteredPlugin, deps: RouteDeps) {
  for (const route of plugin.manifest.contributes.routes ?? []) {
    if (route.versions) {
      registerVersioned(router, plugin, route, deps);
    } else {
      registerUnversioned(router, plugin, route, deps);
    }
  }
}

/** Maps the manifest's route options to Kibana's, field by field. */
function routeOptions(route: RouteDeclaration): RouteConfigOptions<'post'> {
  const options = route.options ?? {};
  const result: RouteConfigOptions<'post'> = {};
  if (route.access) result.access = route.access;
  if (options.timeout) result.timeout = { ...options.timeout };
  if (options.xsrfRequired !== undefined) result.xsrfRequired = options.xsrfRequired;
  if (options.body?.maxBytes) result.body = { maxBytes: options.body.maxBytes };
  if (options.tags) result.tags = options.tags;
  if (options.summary) result.summary = options.summary;
  if (options.description) result.description = options.description;
  return result;
}

/**
 * Kibana's request validation for a route. By default everything passes and the plugin validates.
 * With `hostValidation` (http.routes 1.1), Kibana validates against the route's JSON Schemas and
 * answers `400 { statusCode, error: "Bad Request", message }` itself, the same in every placement
 * and language. The message wording is not part of the contract.
 */
function validation(route: RouteDeclaration) {
  const schemas = route.hostValidation ? (route.schemas ?? {}) : {};
  return {
    params: schemas.params ? schemaValidation(schemas.params, 'request params') : passThrough,
    query: schemas.query ? schemaValidation(schemas.query, 'request query') : passThrough,
    ...(route.method === 'get'
      ? {}
      : { body: schemas.body ? schemaValidation(schemas.body, 'request body') : passThrough }),
  };
}

function registerUnversioned(
  router: IRouter,
  plugin: RegisteredPlugin,
  route: RouteDeclaration,
  deps: RouteDeps
) {
  const handler = createHandler(plugin, route, deps);
  // Every router method has the same signature; `post` has the widest options type. Kibana
  // itself rejects options that do not apply to the method (e.g. a body limit on GET).
  const register = router[route.method] as IRouter['post'];
  register(
    {
      path: route.path,
      security: route.security as RouteSecurity,
      options: routeOptions(route),
      validate: validation(route),
    },
    handler
  );
}

function registerVersioned(
  router: IRouter,
  plugin: RegisteredPlugin,
  route: RouteDeclaration,
  deps: RouteDeps
) {
  const { access, summary, description, ...options } = routeOptions(route);
  const register = router.versioned[route.method] as IRouter['versioned']['post'];
  const versioned = register({
    path: route.path,
    access: access ?? (route.path.startsWith('/internal') ? 'internal' : 'public'),
    security: route.security as RouteSecurity,
    ...(summary ? { summary } : {}),
    ...(description ? { description } : {}),
    options,
  });
  for (const version of route.versions!) {
    versioned.addVersion(
      { version, validate: { request: validation(route) } },
      createHandler(plugin, route, deps, version)
    );
  }
}

function errorResponse(response: KibanaResponseFactory, error: SdkErrorBody) {
  return response.customError({
    statusCode: error.statusCode ?? 500,
    body: {
      message: error.message,
      attributes: { code: error.code, ...(error.details ? { details: error.details } : {}) },
    },
    // A lost plugin is retried in the background: tell clients when to come back. An incompatible
    // plugin is not: it needs a deploy or a restart, so no retry-after.
    ...(error.code === 'unavailable'
      ? { headers: { 'retry-after': String(RETRY_AFTER_SECONDS) } }
      : {}),
  });
}

/** Only `FORWARDED_REQUEST_HEADERS` reach the plugin. Credentials never do. */
export function forwardedHeaders(headers: KibanaRequest['headers']) {
  const forwarded: Record<string, string | string[]> = {};
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = headers[name];
    if (value !== undefined) {
      forwarded[name] = value as string | string[];
    }
  }
  return forwarded;
}

/** Only `ALLOWED_RESPONSE_HEADERS` from the plugin reach the end user; the rest is logged and dropped. */
export function allowedResponseHeaders(
  sdkResponse: SdkResponse,
  logger: Logger
): Record<string, string | string[]> {
  const allowed: Record<string, string | string[]> = {};
  const dropped: string[] = [];
  for (const [rawName, value] of Object.entries(sdkResponse.headers ?? {})) {
    const name = rawName.toLowerCase();
    const valid =
      (ALLOWED_RESPONSE_HEADERS as readonly string[]).includes(name) &&
      (typeof value === 'string' ||
        (Array.isArray(value) && value.every((v) => typeof v === 'string')));
    if (valid && (name !== 'location' || isSafeLocation(sdkResponse.statusCode, value))) {
      allowed[name] = value;
    } else {
      dropped.push(name);
    }
  }
  if (dropped.length > 0) {
    logger.debug(`dropped response headers not allowed for SDK plugins: ${dropped.join(', ')}`);
  }
  return allowed;
}

/** `location` only on 201 or 3xx, and only a relative path on this Kibana (no `//host`). */
function isSafeLocation(statusCode: number, value: string | string[]) {
  const location = Array.isArray(value) ? value[0] : value;
  const relative =
    location.startsWith('/') && !location.startsWith('//') && !location.startsWith('/\\');
  return relative && (statusCode === 201 || (statusCode >= 300 && statusCode < 400));
}

function toKibanaResponse(
  response: KibanaResponseFactory,
  sdkResponse: SdkResponse,
  logger: Logger
): IKibanaResponse {
  const { statusCode, body } = sdkResponse;
  if (!Number.isInteger(statusCode) || statusCode < 200 || statusCode > 599) {
    throw new PlatformSdkError(
      'internal_error',
      `plugin returned an invalid status code ${statusCode}`
    );
  }
  const headers = allowedResponseHeaders(sdkResponse, logger);
  if (statusCode >= 300 && statusCode < 400 && statusCode !== 304 && !headers.location) {
    throw new PlatformSdkError(
      'internal_error',
      `plugin returned ${statusCode} without a safe location`
    );
  }
  if (statusCode >= 400) {
    return response.customError({
      statusCode,
      body: (body ?? { message: `Error ${statusCode}` }) as any,
      headers,
    });
  }
  return response.custom({ statusCode, body: body as any, headers });
}

function createHandler(
  plugin: RegisteredPlugin,
  route: RouteDeclaration,
  deps: RouteDeps,
  apiVersion?: string
): RequestHandler<unknown, unknown, unknown> {
  return async (_context, request, response): Promise<IKibanaResponse> => {
    const problem = plugin.problem;
    if (problem) {
      return errorResponse(response, problem);
    }
    const backend = plugin.backend;
    if (!backend) {
      return errorResponse(response, {
        code: 'unavailable',
        message: `plugin "${plugin.id}" is not started`,
        statusCode: 503,
      });
    }
    try {
      await backend.whenReady(deps.requestReadyTimeoutMs);
    } catch (error) {
      return errorResponse(response, toErrorBody(error));
    }

    const coreStart = await deps.getCoreStart();
    const callback = await deps.callbacks.openRequest(plugin, route, request, coreStart);
    // The end user went away: abort the callback (the plugin sees its scope signal abort).
    const aborted = new AbortController();
    const abortSubscription = request.events.aborted$.subscribe(() => aborted.abort());
    try {
      const invokeRequest: HttpRoutesInvokeRequest = {
        ...callback.envelope,
        routeId: route.id,
        request: {
          method: route.method,
          path: request.url.pathname,
          params: (request.params ?? {}) as Record<string, string>,
          query: (request.query ?? {}) as Record<string, string | string[]>,
          body: request.body ?? null,
          headers: forwardedHeaders(request.headers),
          ...(apiVersion ? { apiVersion } : {}),
        },
      };

      let result;
      try {
        result = await backend.call('http_routes_v1_invoke', invokeRequest, {
          signal: aborted.signal,
          timeoutMs: callback.timeoutMs,
        });
      } catch (error) {
        if (error instanceof PlatformSdkError && STRUCTURED_ERROR_CODES.includes(error.code)) {
          return errorResponse(response, toErrorBody(error));
        }
        // Handler failures become Kibana's usual 500, exactly like a throwing in-process handler.
        throw error;
      }
      return toKibanaResponse(response, result.response, plugin.logger);
    } finally {
      abortSubscription.unsubscribe();
      callback.close();
    }
  };
}

function toErrorBody(error: unknown): SdkErrorBody {
  if (error instanceof PlatformSdkError) {
    // `details` stay in Kibana's log (they may describe the plugin's internals), except for
    // `incompatible`, whose details name versions and hashes an operator needs.
    return {
      code: error.code,
      message: error.message,
      statusCode: error.statusCode,
      ...(error.code === 'incompatible' && error.details ? { details: error.details } : {}),
    };
  }
  return { code: 'internal_error', message: String(error), statusCode: 500 };
}
