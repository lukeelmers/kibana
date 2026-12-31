/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/*
 * Bootstrap for a plugin process spawned by Kibana.
 *
 * Usage: node run_entry.js [--dist] <absolute path of the plugin process entry>
 *
 * It sets up Node the way Kibana sets up its own process, then requires the entry, which calls
 * `runPlugin()` from @kbn/platform-sdk-node. Kibana decides the mode and passes it:
 * - without `--dist` (running from source): `@kbn/setup-node-env` installs the TypeScript require
 *   hook, so the entry may be a `.ts` file;
 * - with `--dist` (running from a distributable): `@kbn/setup-node-env/dist` only hardens the
 *   process, because plugin code is already JavaScript and the require hook is not shipped.
 * Both are resolved by package name from this file, which works in the repository (symlinked
 * workspace packages) and in the distributable (`node_modules/@kbn/*`).
 */

const args = process.argv.slice(2);
const dist = args[0] === '--dist';
const entry = dist ? args[1] : args[0];
if (!entry) {
  process.stderr.write('usage: run_entry.js [--dist] <entry>\n');
  process.exit(1);
}

if (dist) {
  require('@kbn/setup-node-env/dist');
} else {
  require('@kbn/setup-node-env');
}

// The entry is only known at runtime: this file bootstraps whichever plugin entry it is given.
// eslint-disable-next-line import/no-dynamic-require
require(entry);
