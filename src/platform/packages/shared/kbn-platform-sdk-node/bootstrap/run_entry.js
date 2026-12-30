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
 * Usage: node run_entry.js <absolute path of the plugin process entry>
 *
 * It sets up Node the same way Kibana sets up its own process, then requires the entry, which calls
 * `runPlugin()` from @kbn/platform-sdk-node.
 * - From source (development), `src/setup_node_env/index.js` exists and installs the TypeScript
 *   require hook, so the entry may be a `.ts` file.
 * - From a distributable, that file is not shipped and `src/setup_node_env/dist.js` is used instead;
 *   plugin code is already plain JavaScript.
 * The repository (or distributable) root is found by walking up from this file.
 */

const Fs = require('fs');
const Path = require('path');

function findRoot(start) {
  let dir = start;
  while (true) {
    if (Fs.existsSync(Path.join(dir, 'src', 'setup_node_env', 'dist.js'))) {
      return dir;
    }
    const parent = Path.dirname(dir);
    if (parent === dir) {
      throw new Error('could not find the Kibana root (src/setup_node_env) above ' + start);
    }
    dir = parent;
  }
}

const entry = process.argv[2];
if (!entry) {
  process.stderr.write('usage: run_entry.js <entry>\n');
  process.exit(1);
}

const root = findRoot(Fs.realpathSync(__dirname));
const devSetup = Path.join(root, 'src', 'setup_node_env', 'index.js');
// The paths are only known at runtime: this file bootstraps whichever plugin entry it is given.
/* eslint-disable import/no-dynamic-require */
if (Fs.existsSync(devSetup)) {
  require(devSetup);
} else {
  require(Path.join(root, 'src', 'setup_node_env', 'dist.js'));
}

require(entry);
/* eslint-enable import/no-dynamic-require */
