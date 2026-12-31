/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { PluginManifest } from '@kbn/platform-sdk';

/**
 * Platform SDK manifest of the Grok Debugger server side. Kibana registers the routes from this
 * data at setup; the handlers run wherever `platformSdkHost.placement.grokdebugger` says.
 */
export const manifest: PluginManifest = {
  id: 'grokdebugger',
  version: '1.0.0',
  protocol: 1,
  needs: {
    'http.routes': '1.0',
    elasticsearch: '1.0',
    licensing: '1.0',
  },
  contributes: {
    routes: [
      {
        id: 'simulate',
        method: 'post',
        path: '/api/grokdebugger/simulate',
        security: {
          authz: {
            enabled: false,
            reason: 'Relies on es client for authorization',
          },
        },
        // Documentation only: validation runs in the plugin with `requestBodySchema`.
        schemas: {
          body: {
            type: 'object',
            required: ['pattern', 'rawEvent'],
            properties: {
              pattern: { type: 'string', maxLength: 10000 },
              rawEvent: { type: 'string', maxLength: 100000 },
              customPatterns: {
                type: 'object',
                propertyNames: { maxLength: 1000 },
                additionalProperties: { type: 'string', maxLength: 10000 },
                default: {},
              },
            },
            additionalProperties: false,
          },
        },
      },
    ],
  },
};
