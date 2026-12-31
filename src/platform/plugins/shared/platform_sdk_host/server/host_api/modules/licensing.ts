/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { PlatformSdkError } from '@kbn/platform-sdk';
import { toLicenseSnapshot } from '../../license';
import { defineOperation, type HostModule } from './types';

/** licensing@1.0: the current license as plain data. */
export const licensingModule: HostModule = {
  name: 'licensing',
  version: '1.0',
  operations: [
    defineOperation({
      operationId: 'licensing_v1_getLicense',
      scope: 'any',
      handler: async ({ services }) => {
        const licensing = services.getLicensing();
        if (!licensing) {
          throw new PlatformSdkError('not_available', 'the licensing plugin is not enabled');
        }
        return { license: toLicenseSnapshot(await licensing.getLicense()) };
      },
    }),
  ],
};
