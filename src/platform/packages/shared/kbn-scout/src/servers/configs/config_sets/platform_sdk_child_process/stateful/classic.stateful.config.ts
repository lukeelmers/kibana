/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { ScoutServerConfig } from '../../../../../types';
import { defaultConfig } from '../../default/stateful/base.config';

/**
 * Runs platform SDK plugins in their own OS process instead of inside Kibana, so suites under
 * `test/scout_platform_sdk_child_process` exercise the split topology. Placement must be set when
 * Kibana boots, so a runtime setting cannot replace this config set.
 */
export const servers: ScoutServerConfig = {
  ...defaultConfig,
  kbnTestServer: {
    ...defaultConfig.kbnTestServer,
    serverArgs: [
      ...defaultConfig.kbnTestServer.serverArgs,
      '--platformSdkHost.placement.grokdebugger=child_process',
      '--platformSdkHost.placement.nightshiftSources=child_process',
    ],
  },
};
