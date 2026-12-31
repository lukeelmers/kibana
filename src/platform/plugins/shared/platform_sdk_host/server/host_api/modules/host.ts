/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { defineOperation, type HostModule } from './types';

/** Protocol-level operations (no catalog module). */
export const hostModule: HostModule = {
  name: 'host',
  version: '1.0',
  operations: [
    defineOperation({
      operationId: 'host_getDescriptor',
      scope: 'any',
      handler: ({ services }) => services.descriptor,
    }),
  ],
};
