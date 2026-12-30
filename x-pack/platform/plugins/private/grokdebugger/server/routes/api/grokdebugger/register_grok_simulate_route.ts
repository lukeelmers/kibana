/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { errors } from '@elastic/elasticsearch';
import { schema } from '@kbn/config-schema';

import { GrokdebuggerRequest } from '../../../models/grokdebugger_request';
import { GrokdebuggerResponse } from '../../../models/grokdebugger_response';

import { handleEsError } from '../../../lib/handle_es_error';

import type { KibanaFramework } from '../../../lib/kibana_framework';

export const requestBodySchema = schema.object({
  pattern: schema.string({ maxLength: 10000 }),
  rawEvent: schema.string({ maxLength: 100000 }),
  // Dynamic pattern-name keys with string definitions, e.g. { POSTFIX_QUEUEID: '[0-9A-F]{10,11}' }
  customPatterns: schema.recordOf(
    schema.string({ maxLength: 1000 }),
    schema.string({ maxLength: 10000 }),
    { defaultValue: {} }
  ),
});

export function registerGrokSimulateRoute(framework: KibanaFramework) {
  framework.registerRoute(
    {
      // Method, path and security are declared in server/manifest.ts
      id: 'simulate',
      validate: {
        body: requestBodySchema,
      },
    },
    async (request, scope, response) => {
      try {
        const esClient = scope.elasticsearch;
        const grokdebuggerRequest = GrokdebuggerRequest.fromDownstreamJSON(request.body);
        const simulateResponseFromES = await esClient.asCurrentUser.ingest.simulate(
          grokdebuggerRequest.upstreamJSON
        );
        const grokdebuggerResponse = GrokdebuggerResponse.fromUpstreamJSON(simulateResponseFromES);
        return response.ok({
          // Responses are JSON data: spread the model instance into a plain object.
          body: { ...grokdebuggerResponse },
        });
      } catch (error: unknown) {
        if (error instanceof errors.ElasticsearchClientError) {
          return handleEsError({ error, response });
        }
        throw error;
      }
    }
  );
}
