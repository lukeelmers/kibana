/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { resolve } from 'path';
import { REPO_ROOT } from '@kbn/repo-info';
import type { ScoutServerConfig } from '../../../../../types';
import { defaultConfig } from '../../default/stateful/base.config';

/*
 * Kibana with the Grok Debugger server plugin served by its Go implementation, spawned and
 * supervised by Kibana itself (child_process placement with an executable `command`). Build the
 * binary first:
 *   (cd x-pack/platform/plugins/private/grokdebugger/go && go build -o bin/grokdebugger ./cmd/grokdebugger)
 * SCOUT_PLATFORM_SDK_GROKDEBUGGER_COMMAND overrides the path (e.g. a prebuilt binary in CI).
 */
const command =
  process.env.SCOUT_PLATFORM_SDK_GROKDEBUGGER_COMMAND ??
  resolve(REPO_ROOT, 'x-pack/platform/plugins/private/grokdebugger/go/bin/grokdebugger');

export const servers: ScoutServerConfig = {
  ...defaultConfig,
  kbnTestServer: {
    ...defaultConfig.kbnTestServer,
    serverArgs: [
      ...defaultConfig.kbnTestServer.serverArgs,
      `--platformSdkHost.placement.grokdebugger.command=${command}`,
    ],
  },
};
