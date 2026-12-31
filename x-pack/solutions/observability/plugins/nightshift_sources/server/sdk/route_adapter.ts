/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { errors } from '@elastic/elasticsearch';
import { isBoom } from '@hapi/boom';
import type { ResponseFactory, SdkResponse } from '@kbn/platform-sdk';
import type { LocalValidator, RouteImplementation, Scope } from '@kbn/platform-sdk-node';
import {
  makeZodValidationObject,
  noParamsValidationObject,
  parseEndpoint,
  stripNullishRequestParameters,
} from '@kbn/server-route-repository';
import type { ServerRoute, ZodParamsObject } from '@kbn/server-route-repository-utils';
import type { z } from '@kbn/zod/v4';

type AnyRoute = ServerRoute<string, any, any, any, any>;

/**
 * Serves a server-route-repository through the SDK, with the behaviour of `registerRoutes`:
 * - validation: the same strict Zod objects (`makeZodValidationObject`), run with `parse` like
 *   Kibana's router, so 400 messages are the same;
 * - handler params: `stripNullishRequestParameters` of the validated input;
 * - results: `200` with `result || {}`; errors: Boom status and `data`, `499` for an aborted
 *   Elasticsearch request, `500` otherwise, with `{ message, attributes: { data } }`.
 * `resources` builds the per-request resources (`request`, `logger`, dependencies) from the scope.
 */
export function toSdkRoutes(
  repository: Record<string, AnyRoute>,
  ids: Record<string, string>,
  resources: (scope: Scope) => Record<string, unknown>
): Record<string, RouteImplementation> {
  const routes: Record<string, RouteImplementation> = {};
  for (const route of Object.values(repository)) {
    const id = ids[route.endpoint];
    if (!id) {
      throw new Error(`no manifest route id for ${route.endpoint}`);
    }
    const params = 'params' in route ? (route.params as ZodParamsObject | undefined) : undefined;
    const validation = params ? makeZodValidationObject(params) : noParamsValidationObject;
    routes[id] = {
      validate: {
        params: zodValidator(validation.params),
        query: zodValidator(validation.query),
        body: zodValidator(validation.body),
      },
      handler: async (request, scope, response) => {
        const routeResources = resources(scope);
        const logger = routeResources.logger as {
          error(m: unknown): void;
          debug(m: unknown): void;
        };
        try {
          const result = await route.handler({
            ...routeResources,
            params: params
              ? stripNullishRequestParameters({
                  params: request.params,
                  query: request.query,
                  body: request.body,
                })
              : undefined,
          } as any);
          return response.ok({ body: (result || {}) as any });
        } catch (error) {
          return toErrorResponse(error, response, logger);
        }
      },
    };
  }
  return routes;
}

/** Route ids keyed by repository endpoint, from the manifest's method and path. */
export function routeIdsByEndpoint(
  routes: Array<{ id: string; method: string; path: string }>
): Record<string, string> {
  return Object.fromEntries(
    routes.map((route) => [`${route.method.toUpperCase()} ${route.path}`, route.id])
  );
}

/** The endpoints of a repository as `{ method, path }`, for parity checks. */
export function repositoryEndpoints(repository: Record<string, AnyRoute>) {
  return Object.values(repository).map((route) => {
    const { method, pathname } = parseEndpoint(route.endpoint);
    return { method, path: pathname, endpoint: route.endpoint };
  });
}

function zodValidator(schema: z.ZodType): LocalValidator {
  // Kibana's router calls `parse` on Zod rules and answers 400 with the error message.
  return { validate: (value) => schema.parse(value) };
}

function toErrorResponse(
  error: any,
  response: ResponseFactory,
  logger: { error(m: unknown): void; debug(m: unknown): void }
): SdkResponse {
  let statusCode = 500;
  let data: unknown = {};
  if (error instanceof errors.RequestAbortedError) {
    return response.customError({ statusCode: 499, body: { message: 'Client closed request' } });
  }
  if (isBoom(error)) {
    statusCode = error.output.statusCode;
    data = error.data;
  }
  if (statusCode >= 500) {
    logger.error(error);
  } else {
    logger.debug(error);
  }
  return response.customError({
    statusCode,
    body: {
      message: error.message,
      attributes: {
        // Like registerRoutes: a Boom error without data leaves `data` out of the JSON.
        data,
        ...(error instanceof AggregateError
          ? { caused_by: error.errors.map((inner) => ({ message: inner.message })) }
          : {}),
      },
    },
  });
}
