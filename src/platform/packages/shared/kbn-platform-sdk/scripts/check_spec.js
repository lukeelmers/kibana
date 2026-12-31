/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/*
 * Checks the documents in spec/ with standard tools, for spec.test.ts (integration). It runs in a
 * plain Node process because Ajv and swagger-parser compile with `new Function`, which Kibana's
 * Jest setup disallows.
 *
 * Usage: node check_spec.js [manifest.json ...]
 * Prints JSON:
 *   { openapi: { "<file>": { valid, error? } },
 *     manifests: { "<path>": { valid, errors } } }
 * `openapi` validates host.openapi.yaml and plugin.openapi.yaml as OpenAPI 3 (structure and $refs).
 * `manifests` validates each file against manifest.schema.json (JSON Schema 2020-12).
 */

const Fs = require('fs');
const Path = require('path');
const Ajv2020 = require('ajv/dist/2020').default;
const SwaggerParser = require('@apidevtools/swagger-parser');

const SPEC_DIR = Path.resolve(__dirname, '../spec');

async function checkOpenApi(file) {
  try {
    await SwaggerParser.validate(Path.join(SPEC_DIR, file));
    return { valid: true };
  } catch (error) {
    return { valid: false, error: error.message };
  }
}

function checkManifests(files) {
  const schema = JSON.parse(Fs.readFileSync(Path.join(SPEC_DIR, 'manifest.schema.json'), 'utf8'));
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
  const results = {};
  for (const file of files) {
    const valid = validate(JSON.parse(Fs.readFileSync(file, 'utf8')));
    results[file] = { valid, errors: valid ? [] : validate.errors };
  }
  return results;
}

async function main() {
  const openapi = {};
  for (const file of ['host.openapi.yaml', 'plugin.openapi.yaml']) {
    openapi[file] = await checkOpenApi(file);
  }
  process.stdout.write(
    JSON.stringify({ openapi, manifests: checkManifests(process.argv.slice(2)) })
  );
}

main().catch((error) => {
  process.stderr.write(`${error.stack}\n`);
  process.exit(1);
});
