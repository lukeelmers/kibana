#!/usr/bin/env node
/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/*
 * Platform SDK plugin conformance check. Runs a running plugin service through the protocol rules
 * that matter across Kibana versions, against a mock host that answers host calls with the spec's
 * wire examples and checks their credentials. Needs Node 18+ and the spec folder; the manifest
 * check also needs a bootstrapped Kibana checkout (see below). Any plugin language. See the README,
 * "Conformance kit".
 *
 *   KBN_SDK_SECRET=<secret> node check_plugin.mjs --url http://127.0.0.1:5711 \
 *     --manifest <released manifest.json> --spec <kbn-platform-sdk>/spec [--host-version 9.8.0] \
 *     [--skip-routes <id,id>] [--allow-5xx <id,id>] [--validator <validate_manifest.js>] \
 *     [--skip-manifest-validation]
 *
 * The secret comes from `KBN_SDK_SECRET` (or `--secret`, which other local users can see in `ps`).
 * The manifest is validated with `validate_manifest.js` next to this script (schema, cross-field
 * rules and R10, as Kibana admits a manifest it does not ship), run with the Node found on PATH
 * from the Kibana checkout. Without a Kibana checkout the check FAILs unless
 * `--skip-manifest-validation` says it was validated another way.
 * Every declared route is invoked once with an empty request and a superuser principal, against
 * the mock host. A route that answers 5xx FAILs unless `--allow-5xx` lists it (e.g. a route that
 * needs data the mock host does not have). `--skip-routes` lists routes whose handler must not
 * run (destructive ones, or ones with side effects outside host calls); their past-deadline and
 * authentication checks still run, since a conforming plugin answers those without the handler.
 * Prints 1 line per check (PASS, FAIL or SKIP, name, detail) and exits 0 when no check FAILs, 1
 * when one does, 2 on bad arguments. Re-run it against each Kibana version line the release must
 * support by passing that line's spec folder (the host matrix).
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FLAGS = new Set(['skip-manifest-validation']);
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const name = process.argv[i].replace(/^--/, '');
  if (FLAGS.has(name)) {
    args[name] = true;
  } else {
    args[name] = process.argv[++i];
  }
}
args.secret ??= process.env.KBN_SDK_SECRET;
for (const required of ['url', 'secret', 'manifest', 'spec']) {
  if (!args[required]) {
    process.stderr.write(
      'usage: KBN_SDK_SECRET=<secret> check_plugin.mjs --url <plugin url> ' +
        '--manifest <manifest.json> --spec <spec folder> [--host-version <x.y.z>] ' +
        '[--skip-routes <id,id>] [--allow-5xx <id,id>] [--validator <path>] ' +
        '[--skip-manifest-validation]\n'
    );
    process.exit(2);
  }
}

/**
 * RFC 8785 (JCS) canonical JSON: object keys sorted by UTF-16 code units at every level, no
 * whitespace, ECMAScript number and string serialization. The manifest identity the host hashes.
 */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
const manifestHash = (manifest) =>
  `sha256:${crypto.createHash('sha256').update(canonicalJson(manifest)).digest('hex')}`;

const manifest = JSON.parse(fs.readFileSync(args.manifest, 'utf8'));
const base = args.url.replace(/\/$/, '');
const auth = { authorization: `Bearer ${args.secret}`, 'content-type': 'application/json' };
let failures = 0;
const report = (ok, name, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const skip = (name, detail) => console.log(`SKIP ${name} - ${detail}`);

// 0. The kit's own canonical JSON against the spec's RFC 8785 vectors, then the manifest itself.
const vectorsPath = path.join(args.spec, 'examples/canonical_json/vectors.json');
if (fs.existsSync(vectorsPath)) {
  const { vectors } = JSON.parse(fs.readFileSync(vectorsPath, 'utf8'));
  const wrong = vectors.filter((v) => canonicalJson(JSON.parse(v.input)) !== v.canonical);
  report(
    wrong.length === 0,
    'canonical JSON matches the RFC 8785 vectors',
    wrong.map((v) => v.name).join(', ')
  );
}
const validator =
  args.validator ?? path.join(path.dirname(fileURLToPath(import.meta.url)), 'validate_manifest.js');
if (args['skip-manifest-validation']) {
  skip('the manifest is valid', '--skip-manifest-validation');
} else {
  const run = fs.existsSync(validator)
    ? spawnSync(process.execPath, [validator, path.resolve(args.manifest)], { encoding: 'utf8' })
    : undefined;
  if (run?.status === 0) {
    report(true, 'the manifest is valid (schema, cross-field rules, R10)');
  } else if (run?.status === 1) {
    report(
      false,
      'the manifest is valid (schema, cross-field rules, R10)',
      run.stdout.trim().split('\n').join('; ')
    );
  } else {
    report(
      false,
      'the manifest is valid (schema, cross-field rules, R10)',
      `could not run ${validator} (${run ? (run.stderr || run.error?.message || `exit ${run.status}`).trim().split('\n')[0] : 'not found'}); ` +
        'run the kit from a bootstrapped Kibana checkout, or pass --skip-manifest-validation'
    );
  }
}

// Mock host: operation paths from host.openapi.yaml, responses from spec/examples/wire.
const hostYaml = fs.readFileSync(path.join(args.spec, 'host.openapi.yaml'), 'utf8');
const operationAt = {};
let currentPath;
for (const line of hostYaml.split('\n')) {
  const pathLine = line.match(/^ {2}(\/v1\/[^:]+):\s*$/);
  if (pathLine) currentPath = pathLine[1];
  const operationLine = line.match(/^\s+operationId:\s*(\S+)/);
  if (operationLine && currentPath) operationAt[currentPath] = operationLine[1];
}
const wireExamples = {};
for (const file of fs.readdirSync(path.join(args.spec, 'examples/wire'))) {
  const example = JSON.parse(fs.readFileSync(path.join(args.spec, 'examples/wire', file), 'utf8'));
  wireExamples[example.operationId] = example;
}
const hostCalls = [];
/** Scope tokens the kit issued, and the majors it negotiated (the manifest `needs`). */
const issuedTokens = new Set();
const negotiatedMajors = {};
const hostCallProblems = [];
const mockHost = http.createServer((req, res) => {
  req.resume();
  const operationId = operationAt[req.url];
  hostCalls.push(operationId ?? req.url);
  const refuse = (status, code, problem) => {
    hostCallProblems.push(`${req.method} ${req.url}: ${problem}`);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code, message: code, statusCode: status } }));
  };
  if (req.headers.authorization !== `Bearer ${args.secret}`) {
    return refuse(401, 'unauthorized', 'no or wrong authorization: Bearer <secret>');
  }
  if (!issuedTokens.has(req.headers['kbn-sdk-scope'])) {
    return refuse(401, 'unauthorized', 'kbn-sdk-scope is not the token of a callback scope');
  }
  const module = req.url.match(/^\/v1\/([^/@]+)@(\d+)\//);
  if (module) {
    const major =
      negotiatedMajors[module[1]] ?? (['logging', 'config'].includes(module[1]) ? '1' : undefined);
    if (major === undefined) {
      return refuse(403, 'forbidden', `module ${module[1]} is not in the manifest needs`);
    }
    if (module[2] !== major) {
      return refuse(404, 'not_found', `major ${module[2]} of ${module[1]}, negotiated ${major}`);
    }
  }
  const example = operationId && wireExamples[operationId];
  res.writeHead(example ? example.response.status : 404, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify(
      example ? example.response.body : { error: { code: 'not_found', message: req.url } }
    )
  );
});
await new Promise((resolve) => mockHost.listen(0, '127.0.0.1', resolve));
const hostUrl = `http://127.0.0.1:${mockHost.address().port}`;

const list = (value) => new Set((value ?? '').split(',').filter(Boolean));
const skipRoutes = list(args['skip-routes']);
const allow5xx = list(args['allow-5xx']);

/** 1 request to the plugin. A connection failure is status 0, so the check fails and the run goes on. */
async function call(method, route, body, headers = auth) {
  let res;
  try {
    res = await fetch(`${base}${route}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    return {
      status: 0,
      body: { error: { code: `connection: ${error.cause?.code ?? error.message}` } },
    };
  }
  let json;
  try {
    json = await res.json();
  } catch {
    json = undefined;
  }
  return { status: res.status, body: json };
}

const instanceId = `conformance-${process.pid}`;
const issue = (token) => {
  issuedTokens.add(token);
  return token;
};
const servedModules = { ...manifest.needs };
for (const [name, version] of Object.entries(servedModules)) {
  negotiatedMajors[name] = String(version).split('.')[0];
}
const init = (overrides = {}) => ({
  pluginId: manifest.id,
  protocol: 1,
  modules: servedModules,
  config: {},
  host: {
    protocol: [1],
    modules: Object.fromEntries(Object.entries(servedModules).map(([n, v]) => [n, [v]])),
    info: {
      kibanaVersion: args['host-version'] ?? '9.7.0',
      buildFlavor: 'traditional',
      dev: false,
      instanceId,
    },
  },
  logLevel: 'info',
  stdoutCaptured: false,
  ...overrides,
});
const envelope = (deadlineOffsetMs, fromInstance = instanceId) => ({
  host: { url: hostUrl, protocol: 1, instanceId: fromInstance, futureHostField: 1 },
  scope: {
    id: `scp_${crypto.randomBytes(8).toString('hex')}`,
    token: issue(crypto.randomBytes(32).toString('base64url')),
    kind: 'request',
    deadline: Date.now() + deadlineOffsetMs,
    principal: { username: 'conformance', roles: ['superuser'] },
    space: 'default',
    locale: 'en',
    elasticsearch: { mode: 'proxy' },
    license: { isAvailable: true, isActive: true, type: 'trial', status: 'active' },
    futureScopeField: { x: 1 },
  },
  futureTopLevelField: true,
});

// 1. Discovery and identity: the process must serve the manifest Kibana loads.
const health = await call('GET', '/v1/health', undefined, {});
report(
  health.status === 200 && health.body?.pluginId === manifest.id && health.body?.protocol === 1,
  'health answers without credentials',
  JSON.stringify(health.body)
);
const served = await call('GET', '/v1/manifest');
const want = manifestHash(manifest);
const got = served.status === 200 ? manifestHash(served.body) : `HTTP ${served.status}`;
report(got === want, 'the process serves the released manifest (same hash)', `${got} vs ${want}`);
const wrongSecret = await call('POST', '/v1/init', init(), {
  'content-type': 'application/json',
  authorization: `Bearer ${'w'.repeat(43)}`,
});
report(wrongSecret.status === 401, 'init with a wrong secret is 401', `${wrongSecret.status}`);
// Every authenticated operation of plugin.openapi.yaml, with a wrong and without a secret.
const pluginYaml = fs.readFileSync(path.join(args.spec, 'plugin.openapi.yaml'), 'utf8');
const pluginOperations = [];
let operationPath;
for (const line of pluginYaml.split('\n')) {
  const pathLine = line.match(/^ {2}(\/v1\/[^:]+):\s*$/);
  if (pathLine) operationPath = pathLine[1];
  const methodLine = line.match(/^ {4}(get|post|put|delete):\s*$/);
  if (methodLine && operationPath)
    pluginOperations.push({
      method: methodLine[1].toUpperCase(),
      path: operationPath,
      open: false,
    });
  if (/^ {6}security: \[\]\s*$/.test(line) && pluginOperations.length > 0)
    pluginOperations.at(-1).open = true;
}
for (const operation of pluginOperations.filter((o) => !o.open)) {
  const body = operation.method === 'GET' ? undefined : envelope(30_000);
  const results = [];
  for (const headers of [
    { 'content-type': 'application/json', authorization: `Bearer ${'w'.repeat(43)}` },
    { 'content-type': 'application/json' },
  ]) {
    results.push((await call(operation.method, operation.path, body, headers)).status);
  }
  report(
    results.every((status) => status === 401),
    `${operation.method} ${operation.path} with a wrong or no secret is 401`,
    results.join(', ')
  );
}

// 2. Negotiation, as an older and a newer host would do it.
const firstRoute = manifest.contributes?.routes?.[0];
if (!health.body?.initialized && firstRoute) {
  const early = await call('POST', '/v1/http.routes@1/invoke', {
    ...envelope(60_000),
    routeId: firstRoute.id,
    request: {
      method: firstRoute.method,
      path: firstRoute.path,
      params: {},
      query: {},
      body: null,
      headers: {},
    },
  });
  report(
    early.status === 503 && early.body?.error?.code === 'unavailable',
    'a scoped callback before init is 503 unavailable',
    `${early.status} ${early.body?.error?.code}`
  );
}
let response = await call('POST', '/v1/init', init({ pluginId: 'someOtherPlugin' }));
report(
  response.status === 503 && response.body?.error?.code === 'incompatible',
  'init for another plugin id is 503 incompatible',
  `${response.status}`
);
response = await call('POST', '/v1/init', init({ protocol: 2 }));
report(
  response.status === 503 && response.body?.error?.code === 'incompatible',
  'init with protocol 2 is 503 incompatible',
  `${response.status}`
);
const [needName, needVersion] =
  Object.entries(manifest.needs).find(([, version]) => !version.endsWith('.0')) ?? [];
if (needName) {
  const older = `${needVersion.split('.')[0]}.0`;
  response = await call(
    'POST',
    '/v1/init',
    init({ modules: { ...servedModules, [needName]: older } })
  );
  report(
    response.status === 503 && response.body?.error?.code === 'incompatible',
    `init offering ${needName}@${older} (needs ${needVersion}) is 503 incompatible`,
    `${response.status}`
  );
}
const newerMinors = Object.fromEntries(
  Object.entries(servedModules).map(([name, version]) => {
    const [major, minor] = version.split('.');
    return [name, `${major}.${Number(minor) + 7}`];
  })
);
response = await call(
  'POST',
  '/v1/init',
  init({
    modules: newerMinors,
    futureInitField: { a: 1 },
    host: { ...init().host, futureHostField: 1, info: { ...init().host.info, futureInfo: 'x' } },
  })
);
report(
  response.status === 200,
  'init from a newer host (higher minors, unknown fields) is accepted',
  `${response.status} ${JSON.stringify(response.body)}`
);
response = await call('POST', '/v1/init', init({ modules: newerMinors }));
report(
  response.status === 200,
  'repeated init with the same config is accepted',
  `${response.status}`
);
response = await call(
  'POST',
  '/v1/init',
  init({ modules: newerMinors, config: { changed: true } })
);
report(
  response.status === 503 && response.body?.error?.code === 'incompatible',
  'repeated init with a different config is 503 incompatible',
  `${response.status}`
);

// 3. Callbacks: unknown envelope fields are ignored; a past deadline is 504 without running.
for (const route of manifest.contributes?.routes ?? []) {
  const request = {
    method: route.method,
    path: route.path,
    params: {},
    query: {},
    body: null,
    headers: {},
    futureRequestField: 1,
  };
  const late = await call('POST', '/v1/http.routes@1/invoke', {
    ...envelope(-1000),
    routeId: route.id,
    request,
  });
  report(
    late.status === 504 && late.body?.error?.code === 'timeout',
    `route ${route.id}: a past deadline is 504 timeout`,
    `${late.status}`
  );
  if (skipRoutes.has(route.id)) continue;
  const live = await call('POST', '/v1/http.routes@1/invoke', {
    ...envelope(30_000),
    routeId: route.id,
    request,
  });
  const wellFormed =
    live.status === 200
      ? Number.isInteger(live.body?.response?.statusCode)
      : typeof live.body?.error?.code === 'string';
  const status = live.status === 200 ? live.body.response.statusCode : live.status;
  const serverError = !Number.isInteger(status) || status >= 500;
  report(
    wellFormed && (!serverError || allow5xx.has(route.id)),
    `route ${route.id}: answers an envelope with unknown fields without a 5xx (mock host)${
      allow5xx.has(route.id) ? ' (5xx allowed)' : ''
    }`,
    `${live.status} ${live.body?.response?.statusCode ?? live.body?.error?.code}`
  );
}
if (firstRoute) {
  const stranger = await call('POST', '/v1/http.routes@1/invoke', {
    ...envelope(30_000, `${instanceId}-not-initialized`),
    routeId: firstRoute.id,
    request: {
      method: firstRoute.method,
      path: firstRoute.path,
      params: {},
      query: {},
      body: null,
      headers: {},
    },
  });
  report(
    stranger.status === 503 && stranger.body?.error?.code === 'unavailable',
    'a callback from a Kibana instance that did not init this process is 503 unavailable',
    `${stranger.status} ${stranger.body?.error?.code}`
  );
}
const unknownRoute = await call('POST', '/v1/http.routes@1/invoke', {
  ...envelope(30_000),
  routeId: '__no_such_route__',
  request: { method: 'get', path: '/x', params: {}, query: {}, body: null, headers: {} },
});
report(
  [400, 404].includes(unknownRoute.status),
  'an unknown route id is refused',
  `${unknownRoute.status}`
);

report(
  hostCallProblems.length === 0,
  'host calls carry the secret, the callback scope token and the negotiated major',
  hostCallProblems.length > 0
    ? [...new Set(hostCallProblems)].join('; ')
    : `${hostCalls.length} calls`
);
console.log(`host calls made to the mock host: ${[...new Set(hostCalls)].join(', ') || 'none'}`);
mockHost.close();
process.exit(failures === 0 ? 0 : 1);
