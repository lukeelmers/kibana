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
 * wire examples. Needs only Node 18+ and the spec folder: no Kibana checkout, no dependencies, any
 * plugin language. See the README, "Conformance kit".
 *
 *   node check_plugin.mjs --url http://127.0.0.1:5711 --secret <secret> \
 *     --manifest <released manifest.json> --spec <kbn-platform-sdk>/spec [--host-version 9.8.0] \
 *     [--skip-routes <id,id>]
 *
 * Every declared route is invoked once with an empty request (`--skip-routes` lists routes whose
 * handler must not run, e.g. destructive ones; their past-deadline check still runs, since a
 * conforming plugin answers it without running the handler).
 * Prints 1 line per check (PASS or FAIL, name, detail) and exits 0 when every check passes, 1 when
 * one fails, 2 on bad arguments. Re-run it against each Kibana version line the release must support
 * by passing that line's spec folder (the host matrix).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
}
for (const required of ['url', 'secret', 'manifest', 'spec']) {
  if (!args[required]) {
    process.stderr.write(
      'usage: check_plugin.mjs --url <plugin url> --secret <secret> --manifest <manifest.json> ' +
        '--spec <spec folder> [--host-version <x.y.z>] [--skip-routes <id,id>]\n'
    );
    process.exit(2);
  }
}

/** JSON with object keys sorted at every level: the manifest identity the host hashes. */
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
const mockHost = http.createServer((req, res) => {
  req.resume();
  const operationId = operationAt[req.url];
  hostCalls.push(operationId ?? req.url);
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

const skipRoutes = new Set((args['skip-routes'] ?? '').split(',').filter(Boolean));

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
const servedModules = { ...manifest.needs };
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
const envelope = (deadlineOffsetMs) => ({
  host: { url: hostUrl, protocol: 1, instanceId, futureHostField: 1 },
  scope: {
    id: `scp_${crypto.randomBytes(8).toString('hex')}`,
    token: crypto.randomBytes(32).toString('base64url'),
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

// 1. Discovery and identity: the process must be the artifact whose manifest Kibana loads.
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
  report(
    wellFormed && live.status !== 503,
    `route ${route.id}: answers an envelope with unknown fields (mock host)`,
    `${live.status} ${live.body?.response?.statusCode ?? live.body?.error?.code}`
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

console.log(`host calls made to the mock host: ${[...new Set(hostCalls)].join(', ') || 'none'}`);
mockHost.close();
process.exit(failures === 0 ? 0 : 1);
