/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/*
 * Validates a plugin manifest file the way Kibana does at admission, as far as it can without a
 * running Kibana: `manifest.schema.json`, the cross-field rules (R1-R9) and the rolling upgrade
 * rule (R10). Needs a bootstrapped Kibana checkout. The conformance kit runs it.
 *
 * Usage: node validate_manifest.js <manifest.json>
 * Prints 1 line per problem. Exits 0 when the manifest is valid, 1 when it is not, 2 on bad usage.
 * Not covered here (Kibana checks them against its own state at admission): id and name
 * collisions with other plugins, route collisions, permissions outside the operator's allowlist.
 */

require('@kbn/setup-node-env');
const Fs = require('fs');
const { validateManifest, checkRollingUpgradeRules } = require('../src/manifest');

const [manifestPath] = process.argv.slice(2);
if (!manifestPath) {
  process.stderr.write('usage: validate_manifest.js <manifest.json>\n');
  process.exit(2);
}
let manifest;
try {
  manifest = JSON.parse(Fs.readFileSync(manifestPath, 'utf8'));
} catch (error) {
  process.stdout.write(`cannot read ${manifestPath}: ${error.message}\n`);
  process.exit(1);
}
const structural = validateManifest(manifest);
const problems = structural.length > 0 ? structural : checkRollingUpgradeRules(manifest);
for (const problem of problems) process.stdout.write(`${problem}\n`);
process.exit(problems.length > 0 ? 1 : 0);
