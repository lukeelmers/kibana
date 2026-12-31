/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { httpServiceMock, httpServerMock, loggingSystemMock } from '@kbn/core/server/mocks';
import type { RouteValidationFunction } from '@kbn/core/server';
import { SchemaTypeError, ValidationError } from '@kbn/config-schema';
import type { PluginManifest } from '@kbn/platform-sdk';
import { createHarness } from './__fixtures__/harness';
import { registerPlaceholderRoute, splitProblem } from './routes';

describe('splitProblem', () => {
  it('splits the namespace and path off a validation problem', () => {
    expect(splitProblem('[request body.a.b]: expected string', 'request body')).toEqual({
      path: ['a', 'b'],
      reason: 'expected string',
    });
    expect(splitProblem('[request body]: expected object', 'request body')).toEqual({
      path: [],
      reason: 'expected object',
    });
    expect(splitProblem('something else', 'request body')).toEqual({
      path: [],
      reason: 'something else',
    });
  });
});

describe('host validation (http.routes 1.1)', () => {
  const manifest: PluginManifest = {
    id: 'v',
    version: '1.0.0',
    protocol: 1,
    needs: { 'http.routes': '1.1' },
    contributes: {
      routes: [
        {
          id: 'simulate',
          method: 'post',
          path: '/internal/v/simulate',
          security: { authz: { requiredPrivileges: ['v'] } },
          hostValidation: true,
          schemas: {
            body: {
              type: 'object',
              properties: {
                pattern: { type: 'string' },
                nested: { type: 'object', properties: { n: { type: 'integer' } } },
              },
              required: ['pattern'],
            },
          },
        },
      ],
    },
  };

  it('answers 400 with the namespace and path once (B1)', () => {
    const harness = createHarness();
    harness.register(manifest);
    const [config] = harness.router.post.mock.calls.find(
      ([routeConfig]) => routeConfig.path === '/internal/v/simulate'
    )!;
    const body = (config.validate as { body: RouteValidationFunction<unknown> }).body;
    // What core's RouteValidator does with a validation function's result (RouteValidationError
    // is a SchemaTypeError with the message and path).
    const validator = {
      getBody(data: unknown) {
        const result = body(data, {
          ok: <T>(value: T) => ({ value }),
          badRequest: (error: unknown, path?: string[]) => ({
            error: new SchemaTypeError(String(error), path ?? []) as any,
          }),
        });
        if (result.error) throw new ValidationError(result.error, 'request body');
        return result.value;
      },
    };
    const messageOf = (data: unknown) => {
      try {
        validator.getBody(data);
      } catch (error) {
        return error.message as string;
      }
      throw new Error('expected a validation error');
    };
    const once = (message: string) => message.split('request body').length === 2;
    const typeError = messageOf({ pattern: 1 });
    expect(typeError).toMatch(/^\[request body\.pattern\]: expected value of type/);
    expect(once(typeError)).toBe(true);
    const nested = messageOf({ pattern: 'x', nested: { n: 'no' } });
    expect(nested).toMatch(/^\[request body\.nested\.n\]: /);
    expect(once(nested)).toBe(true);
    const missing = messageOf({});
    expect(missing).toMatch(/^\[request body\.pattern\]: /);
    expect(once(missing)).toBe(true);
    expect(validator.getBody({ pattern: 'x' })).toEqual({ pattern: 'x' });
  });
});

describe('registerPlaceholderRoute', () => {
  const error = {
    code: 'incompatible' as const,
    message: 'plugin "r" is disabled because Kibana refused its manifest',
    statusCode: 503,
    details: { reason: 'invalid_manifest' },
  };

  it('answers 503 with the reason, without retry-after', async () => {
    const router = httpServiceMock.createRouter();
    registerPlaceholderRoute(
      router,
      { method: 'get', path: '/api/r/things' },
      error,
      loggingSystemMock.createLogger()
    );
    expect(router.get).toHaveBeenCalledTimes(1);
    const [config, handler] = router.get.mock.calls[0];
    expect(config).toMatchObject({
      path: '/api/r/things',
      security: { authz: { enabled: false } },
    });
    const response = httpServerMock.createResponseFactory();
    await handler({} as any, httpServerMock.createKibanaRequest(), response);
    expect(response.customError).toHaveBeenCalledWith({
      statusCode: 503,
      body: {
        message: error.message,
        attributes: { code: 'incompatible', details: error.details },
      },
    });
  });
});
