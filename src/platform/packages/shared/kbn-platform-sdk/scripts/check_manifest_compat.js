/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/*
 * Saved object compatibility check for a plugin manifest shipped outside Kibana's repository: run
 * it in the plugin's CI against the manifest of the last release.
 *
 * Usage: node check_manifest_compat.js <previous manifest.json> <next manifest.json>
 * Exits 1 and prints 1 line per problem when the next manifest is not compatible (see
 * `checkManifestCompatibility` in src/compat.ts and the README, "Saved objects outside the repo").
 */

require('@kbn/setup-node-env');
const Fs = require('fs');
const { checkManifestCompatibility } = require('../src/compat');
const { validateManifest } = require('../src/manifest');

const [previousPath, nextPath] = process.argv.slice(2);
if (!previousPath || !nextPath) {
  process.stderr.write('usage: check_manifest_compat.js <previous.json> <next.json>\n');
  process.exit(2);
}
const read = (path) => JSON.parse(Fs.readFileSync(path, 'utf8'));
const previous = read(previousPath);
const next = read(nextPath);
const problems = [
  ...validateManifest(next).map((problem) => `invalid next manifest: ${problem}`),
  ...checkManifestCompatibility(previous, next),
];
for (const problem of problems) process.stdout.write(`${problem}\n`);
process.exit(problems.length > 0 ? 1 : 0);
