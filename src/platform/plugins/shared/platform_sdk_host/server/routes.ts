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
  RouteMethod,
  RouteSecurity,
  RouteValidationFunction,
} from '@kbn/core/server';
import type { LicensingPluginStart } from '@kbn/licensing-plugin/server';
import {
  PlatformSdkError,
  type HttpRoutesInvokeRequest,
  type RouteDeclaration,
  type SdkErrorBody,
  type SdkResponse,
} from '@kbn/platform-sdk';
import { signToken } from '@kbn/platform-sdk-node';
import { toLicenseSnapshot } from './license';
import type { RegisteredPlugin } from './registered_plugin';
import type { ScopeStore } from './scopes';

/** Request headers never forwarded to a plugin: they carry credentials. */
const CREDENTIAL_HEADERS = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
  'es-client-authentication',
  'x-api-key',
]);

/** Lifetime of a scope token. The scope itself closes as soon as the callback returns. */
const SCOPE_TOKEN_TTL_SECONDS = 300;

/** Accepts any value: validation runs in the plugin, with the plugin's own schemas. */
const passThrough: RouteValidationFunction<unknown> = (data, { ok }) => ok(data);

export interface RouteDeps {
  scopes: ScopeStore;
  getCoreStart(): Promise<CoreStart>;
  getLicensing(): LicensingPluginStart | undefined;
  requestReadyTimeoutMs: number;
}

/**
 * Registers every route declared in the manifest with Kibana's router, synchronously, from data.
 * The handler opens a scope, mints the scope token, calls the plugin and maps its response.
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

function routeOptions(route: RouteDeclaration): RouteConfigOptions<RouteMethod> {
  const options = route.options ?? {};
  return {
    ...(route.access ? { access: route.access } : {}),
    ...(options.timeout ? { timeout: options.timeout } : {}),
    ...(options.body?.maxBytes ? { body: { maxBytes: options.body.maxBytes } } : {}),
    ...(options.xsrfRequired !== undefined ? { xsrfRequired: options.xsrfRequired } : {}),
    ...(options.tags ? { tags: options.tags } : {}),
    ...(options.summary ? { summary: options.summary } : {}),
    ...(options.description ? { description: options.description } : {}),
  } as RouteConfigOptions<RouteMethod>;
}

function validation(route: RouteDeclaration) {
  return {
    params: passThrough,
    query: passThrough,
    ...(route.method === 'get' ? {} : { body: passThrough }),
  };
}

function registerUnversioned(
  router: IRouter,
  plugin: RegisteredPlugin,
  route: RouteDeclaration,
  deps: RouteDeps
) {
  const config = {
    path: route.path,
    security: route.security as RouteSecurity,
    options: routeOptions(route),
    validate: validation(route),
  };
  const handler = createHandler(plugin, route, deps);
  router[route.method](config as any, handler);
}

function registerVersioned(
  router: IRouter,
  plugin: RegisteredPlugin,
  route: RouteDeclaration,
  deps: RouteDeps
) {
  const options = routeOptions(route);
  const versioned = router.versioned[route.method]({
    path: route.path,
    access: route.access ?? (route.path.startsWith('/internal') ? 'internal' : 'public'),
    security: route.security as RouteSecurity,
    ...(options.summary ? { summary: options.summary } : {}),
    ...(options.description ? { description: options.description } : {}),
    options: {
      ...(options.timeout ? { timeout: options.timeout } : {}),
      ...(options.body ? { body: options.body } : {}),
      ...(options.tags ? { tags: options.tags } : {}),
      ...(options.xsrfRequired !== undefined ? { xsrfRequired: options.xsrfRequired } : {}),
    } as any,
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
  });
}

function spaceFromBasePath(basePath: string) {
  const match = /\/s\/([a-z0-9_-]+)$/.exec(basePath);
  return match ? match[1] : 'default';
}

function filterHeaders(headers: KibanaRequest['headers']) {
  const filtered: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && !CREDENTIAL_HEADERS.has(name.toLowerCase())) {
      filtered[name.toLowerCase()] = value as string | string[];
    }
  }
  return filtered;
}

function toKibanaResponse(response: KibanaResponseFactory, sdkResponse: SdkResponse) {
  const { statusCode, body, headers } = sdkResponse;
  if (statusCode >= 400) {
    return response.customError({
      statusCode,
      body: (body ?? { message: `Error ${statusCode}` }) as any,
      ...(headers ? { headers } : {}),
    });
  }
  return response.custom({
    statusCode,
    body: body as any,
    ...(headers ? { headers } : {}),
  });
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
    const scope = deps.scopes.openScope(plugin.id, request);
    const abortSubscription = request.events.aborted$.subscribe(() => scope.controller.abort());
    try {
      const user = coreStart.security.authc.getCurrentUser(request);
      const token = signToken(
        {
          pluginId: plugin.id,
          scopeId: scope.id,
          principal: user
            ? {
                username: user.username,
                roles: [...user.roles],
                ...(user.profile_uid ? { profile_uid: user.profile_uid } : {}),
              }
            : null,
          space: spaceFromBasePath(coreStart.http.basePath.get(request)),
          requestId: request.id,
        },
        plugin.secret,
        { ttlSeconds: SCOPE_TOKEN_TTL_SECONDS }
      );

      const licensing = deps.getLicensing();
      const license =
        plugin.manifest.needs.licensing !== undefined && licensing
          ? toLicenseSnapshot(await licensing.getLicense())
          : undefined;

      const invokeRequest: HttpRoutesInvokeRequest = {
        routeId: route.id,
        request: {
          method: route.method,
          path: request.url.pathname,
          params: (request.params ?? {}) as Record<string, string>,
          query: (request.query ?? {}) as Record<string, unknown>,
          body: request.body ?? null,
          headers: filterHeaders(request.headers),
          ...(apiVersion ? { apiVersion } : {}),
        },
        scope: {
          id: scope.id,
          elasticsearch: { mode: 'proxy' },
          ...(license ? { license } : {}),
        },
      };

      let result;
      try {
        result = await backend.invokeRoute(invokeRequest, token, scope.controller.signal);
      } catch (error) {
        if (
          error instanceof PlatformSdkError &&
          ['unavailable', 'incompatible', 'timeout', 'aborted'].includes(error.code)
        ) {
          return errorResponse(response, toErrorBody(error));
        }
        // Handler failures become Kibana's usual 500, exactly like a throwing in-process handler.
        throw error;
      }
      return toKibanaResponse(response, result.response);
    } finally {
      abortSubscription.unsubscribe();
      deps.scopes.closeScope(scope.id);
    }
  };
}

function toErrorBody(error: unknown): SdkErrorBody {
  if (error instanceof PlatformSdkError) {
    return { code: error.code, message: error.message, statusCode: error.statusCode };
  }
  return { code: 'internal_error', message: String(error), statusCode: 500 };
}
