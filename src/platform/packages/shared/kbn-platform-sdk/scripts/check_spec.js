/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/*
 * Validates JSON documents against spec/manifest.schema.json with Ajv (JSON Schema 2020-12).
 * Used by spec.test.ts. It runs in a separate process because Ajv compiles schemas with
 * `new Function`, which Kibana's Jest setup disallows.
 *
 * Usage: node validate_manifest_schema.js <file.json> [...]
 * Prints a JSON object of file path to { valid, errors }.
 */

const Fs = require('fs');
const Path = require('path');
const Ajv2020 = require('ajv/dist/2020').default;

const schema = JSON.parse(
  Fs.readFileSync(Path.resolve(__dirname, '../spec/manifest.schema.json'), 'utf8')
);
const validate = new Ajv2020({ allErrors: true, strict: false }).compile(schema);

const results = {};
process.argv.slice(2).forEach(function (file) {
  const valid = validate(JSON.parse(Fs.readFileSync(file, 'utf8')));
  results[file] = { valid: valid, errors: valid ? [] : validate.errors };
});
process.stdout.write(JSON.stringify(results));
