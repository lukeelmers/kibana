/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { runPlugin } from '@kbn/platform-sdk-node';
import { testPlugin } from './test_plugin';

// `SDK_TEST_PLUGIN_VERSION` serves another release of the same plugin (another manifest), to test
// how Kibana treats a process that is not the artifact it loaded.
const version = process.env.SDK_TEST_PLUGIN_VERSION;
const definition = version
  ? { ...testPlugin, manifest: { ...testPlugin.manifest, version } }
  : testPlugin;

runPlugin(definition).catch((error) => {
  process.stderr.write(`${error.stack}\n`);
  process.exit(1);
});
