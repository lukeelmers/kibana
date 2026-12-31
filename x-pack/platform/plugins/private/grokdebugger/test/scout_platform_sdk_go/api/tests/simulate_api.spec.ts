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
 * The same API tests as test/scout_platform_sdk_child_process/api, run against Kibana with the Grok
 * Debugger server served by its Go implementation (../../go), which Kibana spawns and supervises
 * (platformSdkHost.placement.grokdebugger: { command }). The binary must be built first, so the
 * suite is local only.
 */
const GROK_DEBUGGER_GO_API_TAGS = ['@local-stateful-classic'];

apiTest.describe(
  'POST api/grokdebugger/simulate (Go child process)',
  {
    tag: GROK_DEBUGGER_GO_API_TAGS,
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
