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
 * Serves the Grok Debugger server plugin from a separately started service (url placement), e.g. the
 * Go implementation in x-pack/platform/plugins/private/grokdebugger/go. Start the service first
 * with the same secret:
 *
 *   KBN_SDK_SECRET=<secret> KBN_SDK_LISTEN_PORT=4110 ./grokdebugger
 *
 * SCOUT_PLATFORM_SDK_GROKDEBUGGER_URL and SCOUT_PLATFORM_SDK_GROKDEBUGGER_SECRET override the
 * defaults below. Nothing in CI starts the service, so suites using this set are local only.
 */
const url = process.env.SCOUT_PLATFORM_SDK_GROKDEBUGGER_URL ?? 'http://127.0.0.1:4110';
const secret =
  process.env.SCOUT_PLATFORM_SDK_GROKDEBUGGER_SECRET ??
  'scout-platform-sdk-url-placement-secret-0001';

export const servers: ScoutServerConfig = {
  ...defaultConfig,
  kbnTestServer: {
    ...defaultConfig.kbnTestServer,
    serverArgs: [
      ...defaultConfig.kbnTestServer.serverArgs,
      `--platformSdkHost.placement.grokdebugger.url=${url}`,
      `--platformSdkHost.placement.grokdebugger.secret=${secret}`,
    ],
  },
};
