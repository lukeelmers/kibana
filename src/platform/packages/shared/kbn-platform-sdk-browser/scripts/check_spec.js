/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/*
 * Checks manifests against spec/manifest.schema.json with Ajv (JSON Schema 2020-12), for
 * integration_tests/spec.test.ts. It runs in a plain Node process because Ajv compiles with
 * `new Function`, which Kibana's Jest setup disallows. Same approach as @kbn/platform-sdk.
 *
 * Usage: node check_spec.js [manifest.json ...]
 * Prints JSON: { "<path>": { valid, errors } }
 */

const Fs = require('fs');
const Path = require('path');
const Ajv2020 = require('ajv/dist/2020').default;

const schema = JSON.parse(
  Fs.readFileSync(Path.resolve(__dirname, '../spec/manifest.schema.json'), 'utf8')
);
const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);

const results = {};
for (const file of process.argv.slice(2)) {
  const valid = validate(JSON.parse(Fs.readFileSync(file, 'utf8')));
  results[file] = { valid, errors: valid ? [] : validate.errors };
}
process.stdout.write(JSON.stringify(results));
