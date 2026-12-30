/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

/*
 * Entry of the Grok Debugger server process, used when
 * `platformSdkHost.placement.grokdebugger` is `child_process`.
 */

import { runPlugin } from '@kbn/platform-sdk-node';
import { grokdebuggerPlugin } from './sdk_plugin';

runPlugin(grokdebuggerPlugin).catch((error) => {
  process.stderr.write(`${error.stack}\n`);
  process.exit(1);
});
