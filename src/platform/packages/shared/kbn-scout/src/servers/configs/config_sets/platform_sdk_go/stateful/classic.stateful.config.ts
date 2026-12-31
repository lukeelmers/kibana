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
 * supervised by Kibana itself (child_process placement with an executable `command`). Kibana reads
 * the Go release's own manifest file (`manifestPath`) rather than the one bundled with this build,
 * so a Go release never needs a Kibana build with a matching copy. Build the binary first:
 *   (cd x-pack/platform/plugins/private/grokdebugger/go && go build -o bin/grokdebugger ./cmd/grokdebugger)
 * SCOUT_PLATFORM_SDK_GROKDEBUGGER_COMMAND and SCOUT_PLATFORM_SDK_GROKDEBUGGER_MANIFEST override the
 * paths (e.g. a prebuilt release in CI).
 */
const goPluginDir = resolve(REPO_ROOT, 'x-pack/platform/plugins/private/grokdebugger/go');
const command =
  process.env.SCOUT_PLATFORM_SDK_GROKDEBUGGER_COMMAND ?? resolve(goPluginDir, 'bin/grokdebugger');
const manifestPath =
  process.env.SCOUT_PLATFORM_SDK_GROKDEBUGGER_MANIFEST ??
  resolve(goPluginDir, 'grok/manifest.json');

export const servers: ScoutServerConfig = {
  ...defaultConfig,
  kbnTestServer: {
    ...defaultConfig.kbnTestServer,
    serverArgs: [
      ...defaultConfig.kbnTestServer.serverArgs,
      `--platformSdkHost.placement.grokdebugger.command=${command}`,
      `--platformSdkHost.placement.grokdebugger.manifestPath=${manifestPath}`,
    ],
  },
};
