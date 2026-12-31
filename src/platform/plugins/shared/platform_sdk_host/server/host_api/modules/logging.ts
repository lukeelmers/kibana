/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { PlatformSdkError } from '@kbn/platform-sdk';
import { defineOperation, type HostModule } from './types';

/** Most records accepted in 1 call. */
const MAX_RECORDS = 1000;

/** logging@1.0: re-logs records from plugin processes whose stdout Kibana does not read. */
export const loggingModule: HostModule = {
  name: 'logging',
  version: '1.0',
  operations: [
    defineOperation({
      operationId: 'logging_v1_write',
      scope: 'any',
      handler: ({ plugin }, body) => {
        if (!Array.isArray(body?.records) || body.records.length > MAX_RECORDS) {
          throw new PlatformSdkError(
            'bad_request',
            `"records" must be an array of at most ${MAX_RECORDS} log records`
          );
        }
        let accepted = 0;
        for (const record of body.records) {
          if (plugin.relog(record)) accepted++;
        }
        return { accepted };
      },
    }),
  ],
};
