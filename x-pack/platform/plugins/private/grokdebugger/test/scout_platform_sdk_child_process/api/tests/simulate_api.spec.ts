/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { RoleApiCredentials } from '@kbn/scout';
import { apiTest } from '@kbn/scout';
import { expect } from '@kbn/scout/api';
import {
  BUILT_IN_PATTERN_TEST_DATA,
  COMMON_HEADERS,
  CUSTOM_PATTERN_TEST_DATA,
} from '../../../scout/api/fixtures/constants';

/*
 * The same API tests as test/scout/api, run against Kibana with the Grok Debugger server running in
 * its own process (platformSdkHost.placement.grokdebugger: child_process). The custom server config
 * set only exists for local stateful runs, hence the local-only tag.
 */
const GROK_DEBUGGER_CHILD_PROCESS_API_TAGS = ['@local-stateful-classic'];

apiTest.describe(
  'POST api/grokdebugger/simulate (child_process placement)',
  {
    tag: GROK_DEBUGGER_CHILD_PROCESS_API_TAGS,
  },
  () => {
    let adminApiCredentials: RoleApiCredentials;

    apiTest.beforeAll(async ({ requestAuth }) => {
      adminApiCredentials = await requestAuth.getApiKey('admin');
    });

    apiTest('simulates a valid pattern', async ({ apiClient }) => {
      const response = await apiClient.post('api/grokdebugger/simulate', {
        headers: {
          ...COMMON_HEADERS,
          ...adminApiCredentials.apiKeyHeader,
        },
        responseType: 'json',
        body: JSON.stringify({
          rawEvent: BUILT_IN_PATTERN_TEST_DATA.rawEvent,
          pattern: BUILT_IN_PATTERN_TEST_DATA.pattern,
        }),
      });

      expect(response).toHaveStatusCode(200);
      expect(response.body.structuredEvent).toStrictEqual(
        BUILT_IN_PATTERN_TEST_DATA.structuredEvent
      );
      expect(response.body.error).toStrictEqual({});
    });

    apiTest('returns an error response for an invalid pattern', async ({ apiClient }) => {
      const response = await apiClient.post('api/grokdebugger/simulate', {
        headers: {
          ...COMMON_HEADERS,
          ...adminApiCredentials.apiKeyHeader,
        },
        responseType: 'json',
        body: JSON.stringify({
          rawEvent: BUILT_IN_PATTERN_TEST_DATA.rawEvent,
          pattern: 'test',
        }),
      });

      expect(response).toHaveStatusCode(200);
      expect(response.body.error).toBe('Provided Grok patterns do not match data in the input');
      expect(response.body.structuredEvent).toStrictEqual({});
    });

    apiTest('simulates with a valid custom pattern', async ({ apiClient }) => {
      const response = await apiClient.post('api/grokdebugger/simulate', {
        headers: {
          ...COMMON_HEADERS,
          ...adminApiCredentials.apiKeyHeader,
        },
        responseType: 'json',
        body: JSON.stringify({
          rawEvent: CUSTOM_PATTERN_TEST_DATA.rawEvent,
          pattern: CUSTOM_PATTERN_TEST_DATA.pattern,
          customPatterns: CUSTOM_PATTERN_TEST_DATA.customPatterns,
        }),
      });

      expect(response).toHaveStatusCode(200);
      expect(response.body.structuredEvent).toStrictEqual(CUSTOM_PATTERN_TEST_DATA.structuredEvent);
      expect(response.body.error).toStrictEqual({});
    });

    apiTest('rejects an invalid body with a 400 from Kibana', async ({ apiClient }) => {
      const response = await apiClient.post('api/grokdebugger/simulate', {
        headers: {
          ...COMMON_HEADERS,
          ...adminApiCredentials.apiKeyHeader,
        },
        responseType: 'json',
        body: JSON.stringify({ pattern: BUILT_IN_PATTERN_TEST_DATA.pattern }),
      });

      // Kibana validates the body from the manifest schema (hostValidation): status and shape
      // are the contract, the message wording is not.
      expect(response).toHaveStatusCode(400);
      expect(response.body).toMatchObject({
        statusCode: 400,
        error: 'Bad Request',
        message: expect.stringContaining('rawEvent'),
      });
    });

    apiTest(
      'returns the Elasticsearch error for an unknown grok pattern',
      async ({ apiClient }) => {
        const response = await apiClient.post('api/grokdebugger/simulate', {
          headers: {
            ...COMMON_HEADERS,
            ...adminApiCredentials.apiKeyHeader,
          },
          responseType: 'json',
          body: JSON.stringify({ rawEvent: 'x', pattern: '%{NOPE:x}' }),
        });

        expect(response).toHaveStatusCode(400);
        expect(response.body.message).toBe(
          "[patterns] Invalid regex pattern found in: [%{NOPE:x}]. Unable to find pattern [NOPE] in Grok's pattern dictionary"
        );
        expect(response.body.attributes.error.type).toBe('parse_exception');
      }
    );
  }
);
