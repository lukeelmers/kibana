/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { ScoutServerConfig } from '../../../../../types';
import { servers as defaultServers } from '../../default/serverless/observability_complete.serverless.config';

/**
 * Serverless counterpart of the stateful config: the nightshiftSources specs are also tagged
 * for serverless observability, so CI schedules them on this target.
 */
export const servers: ScoutServerConfig = {
  ...defaultServers,
  kbnTestServer: {
    ...defaultServers.kbnTestServer,
    serverArgs: [
      ...defaultServers.kbnTestServer.serverArgs,
      '--platformSdkHost.placement.grokdebugger=child_process',
      '--platformSdkHost.placement.nightshiftSources=child_process',
    ],
  },
};
