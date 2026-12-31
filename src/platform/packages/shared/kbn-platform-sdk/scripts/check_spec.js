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
 *     manifests: { "<path>": { valid, errors } },
 *     wire: { "<operationId>": { operation, problems }, $operations: [...] },
 *     validation: { "<fixture>": { "<case>": valid } } }
 * `openapi` validates host.openapi.yaml and plugin.openapi.yaml as OpenAPI 3 (structure and $refs).
 * `manifests` validates each file against manifest.schema.json (JSON Schema 2020-12).
 * `wire` validates spec/examples/wire/<operation_id>.json (the operationId in snake case, for
 * Kibana's file casing rule; the file names its operationId) against the operation's schemas: the
 * request body, the 200 response body and every error example (an ErrorEnvelope, or a 200 body).
 * `operation` is false when no operation has that id. Ajv runs with strict: false because OpenAPI
 * 3.0 schemas carry `nullable` and `x-kbn-*` annotations.
 * `validation` gives Ajv's verdict on every case of spec/examples/validation, so spec.test.ts can
 * compare it with the fixture and with Kibana's own route validator.
 */

const Fs = require('fs');
const Path = require('path');
const Ajv2020 = require('ajv/dist/2020').default;
const Ajv = require('ajv').default;
const addFormats = require('ajv-formats').default;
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

const EXAMPLES_DIR = Path.join(SPEC_DIR, 'examples');
const readJsonDir = (dir) =>
  Fs.readdirSync(Path.join(EXAMPLES_DIR, dir))
    .filter((file) => file.endsWith('.json'))
    .map((file) => [
      file.replace(/\.json$/, ''),
      JSON.parse(Fs.readFileSync(Path.join(EXAMPLES_DIR, dir, file), 'utf8')),
    ]);

// OpenAPI 3.0 `nullable` without `type` means "any value, null included", which Ajv refuses.
function forAjv(schema, seen = new Map()) {
  if (!schema || typeof schema !== 'object') return schema;
  if (seen.has(schema)) return seen.get(schema);
  const copy = Array.isArray(schema) ? [] : {};
  seen.set(schema, copy);
  for (const [key, value] of Object.entries(schema)) copy[key] = forAjv(value, seen);
  if (!Array.isArray(copy) && copy.nullable && copy.type === undefined) delete copy.nullable;
  return copy;
}

async function checkWire() {
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  const operations = {};
  for (const file of ['host.openapi.yaml', 'plugin.openapi.yaml']) {
    const doc = await SwaggerParser.dereference(Path.join(SPEC_DIR, file));
    const errorSchema = doc.components.schemas.ErrorEnvelope;
    for (const item of Object.values(doc.paths)) {
      for (const op of Object.values(item)) {
        if (!op || !op.operationId) continue;
        operations[op.operationId] = {
          request: op.requestBody && op.requestBody.content['application/json'].schema,
          response: op.responses['200'].content['application/json'].schema,
          error: errorSchema,
        };
      }
    }
  }
  const check = (schema, value, at, problems) => {
    const validate = ajv.compile(forAjv(schema));
    if (!validate(value)) problems.push({ at, errors: validate.errors });
  };
  const results = {};
  const snakeCase = (id) => id.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  for (const [file, example] of readJsonDir('wire')) {
    const id = example.operationId;
    const op = operations[id];
    const problems = [];
    if (!op || snakeCase(id) !== file) {
      results[id || file] = { operation: false, problems };
      continue;
    }
    if (op.request) check(op.request, example.request, 'request', problems);
    else if (example.request !== undefined)
      problems.push({ at: 'request', errors: 'no request body' });
    if (example.response.status !== 200)
      problems.push({ at: 'response', errors: 'status must be 200' });
    check(op.response, example.response.body, 'response', problems);
    (example.errors || []).forEach((error, index) => {
      check(
        error.status === 200 ? op.response : op.error,
        error.body,
        `errors[${index}]`,
        problems
      );
      if (error.status !== 200 && error.body.error.statusCode !== error.status) {
        problems.push({ at: `errors[${index}]`, errors: 'statusCode differs from status' });
      }
    });
    results[id] = { operation: true, problems };
  }
  results.$operations = Object.keys(operations).sort();
  return results;
}

function checkValidationFixtures() {
  const ajv = new Ajv({ allErrors: true, strict: true });
  const results = {};
  for (const [name, fixture] of readJsonDir('validation')) {
    const validate = ajv.compile(fixture.schema);
    results[name] = Object.fromEntries(fixture.cases.map((c) => [c.name, validate(c.value)]));
  }
  return results;
}

async function main() {
  const openapi = {};
  for (const file of ['host.openapi.yaml', 'plugin.openapi.yaml']) {
    openapi[file] = await checkOpenApi(file);
  }
  process.stdout.write(
    JSON.stringify({
      openapi,
      manifests: checkManifests(process.argv.slice(2)),
      wire: await checkWire(),
      validation: checkValidationFixtures(),
    })
  );
}

main().catch((error) => {
  process.stderr.write(`${error.stack}\n`);
  process.exit(1);
});
