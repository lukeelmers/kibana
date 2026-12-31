/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { errors } from '@elastic/elasticsearch';
import {
  ELASTICSEARCH_METHODS,
  ELASTICSEARCH_RESPONSE_HEADERS,
  PlatformSdkError,
  type ElasticsearchRequest,
} from '@kbn/platform-sdk';
import { defineOperation, type HostModule } from './types';

export const INTERNAL_USER_PERMISSION = 'elasticsearch.internalUser';

/**
 * elasticsearch@1.1, proxy mode: the host runs the request with Kibana's cluster client.
 * - `as: currentUser` needs a request scope and uses the end user's credentials, which stay here.
 * - `as: internalUser` needs the `elasticsearch.internalUser` permission. PoC-grade: it runs as the
 *   Kibana system user. The target design is a restricted credential owned by the plugin.
 * - `as: taskUser` (1.1) needs a task scope whose task has an API key: it runs as that key, from the
 *   fake request Task Manager built, which stays here. Anywhere else it is `not_available`.
 * Only method, path, querystring and body reach Elasticsearch; the plugin cannot set headers.
 */
export const elasticsearchModule: HostModule = {
  name: 'elasticsearch',
  version: '1.1',
  operations: [
    defineOperation({
      operationId: 'elasticsearch_v1_request',
      scope: (body) => (body?.as === 'currentUser' ? 'request' : 'any'),
      permission: (body) => (body?.as === 'internalUser' ? INTERNAL_USER_PERMISSION : undefined),
      handler: async ({ scope, signal, services }, body) => {
        const request = validateRequest(body);
        if (request.as === 'taskUser' && !scope.taskRequest) {
          throw new PlatformSdkError(
            'not_available',
            'as taskUser needs the scope of a task run whose task has credentials'
          );
        }
        const clusterClient = services.coreStart().elasticsearch.client;
        const client =
          request.as === 'currentUser'
            ? clusterClient.asScoped(scope.request!).asCurrentUser
            : request.as === 'taskUser'
              ? clusterClient.asScoped(scope.taskRequest!).asCurrentUser
              : clusterClient.asInternalUser;
        const isHead = request.method === 'HEAD';
        try {
          const result = await client.transport.request(
            {
              method: request.method,
              path: request.path,
              ...(request.querystring ? { querystring: request.querystring } : {}),
              ...(request.bulkBody ? { bulkBody: request.bulkBody as any[] } : {}),
              ...(request.body !== undefined ? { body: request.body as any } : {}),
            },
            { meta: true, signal }
          );
          return {
            statusCode: result.statusCode ?? 200,
            headers: pickHeaders(result.headers),
            ...(isHead ? {} : { body: result.body }),
          };
        } catch (error) {
          if (error instanceof errors.ResponseError) {
            return {
              statusCode: error.meta.statusCode ?? 500,
              headers: pickHeaders(error.meta.headers),
              ...(isHead ? {} : { body: error.meta.body }),
            };
          }
          if (error instanceof errors.RequestAbortedError || signal.aborted) {
            throw new PlatformSdkError('aborted', 'Elasticsearch request was aborted');
          }
          if (error instanceof errors.TimeoutError) {
            throw new PlatformSdkError(
              'timeout',
              `Elasticsearch request timed out: ${error.message}`
            );
          }
          throw new PlatformSdkError(
            'upstream_error',
            `Elasticsearch request failed: ${error.message}`
          );
        }
      },
    }),
  ],
};

function validateRequest(body: ElasticsearchRequest): ElasticsearchRequest {
  const fail = (message: string): never => {
    throw new PlatformSdkError('bad_request', message);
  };
  if (body?.as !== 'currentUser' && body?.as !== 'internalUser' && body?.as !== 'taskUser') {
    fail('"as" must be "currentUser", "internalUser" or "taskUser"');
  }
  if (!(ELASTICSEARCH_METHODS as readonly string[]).includes(body.method)) {
    fail(`"method" must be one of ${ELASTICSEARCH_METHODS.join(', ')}`);
  }
  if (typeof body.path !== 'string' || !body.path.startsWith('/')) {
    fail('"path" must be a string starting with "/"');
  }
  if (body.querystring !== undefined) {
    const valid =
      typeof body.querystring === 'object' &&
      body.querystring !== null &&
      !Array.isArray(body.querystring) &&
      Object.values(body.querystring).every((value) =>
        ['string', 'number', 'boolean'].includes(typeof value)
      );
    if (!valid) fail('"querystring" values must be strings, numbers or booleans');
  }
  if (body.bulkBody !== undefined && (!Array.isArray(body.bulkBody) || body.body !== undefined)) {
    fail('"bulkBody" must be an array and cannot be combined with "body"');
  }
  return body;
}

function pickHeaders(headers: Record<string, unknown> | undefined | null) {
  const picked: Record<string, string> = {};
  for (const name of ELASTICSEARCH_RESPONSE_HEADERS) {
    const value = headers?.[name];
    if (value !== undefined && value !== null) {
      picked[name] = Array.isArray(value) ? value.join(', ') : String(value);
    }
  }
  return picked;
}
