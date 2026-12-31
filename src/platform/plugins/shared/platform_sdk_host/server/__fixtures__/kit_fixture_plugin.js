/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/*
 * A plugin service written against the wire protocol with plain Node (no SDK runtime), for the
 * conformance kit's own tests. With no DEFECT it conforms; each DEFECT breaks 1 rule the kit must
 * catch:
 * - route_500: routes answer 500 internal_error
 * - no_callback_auth: only init checks the secret
 * - host_no_scope_token: host calls carry no kbn-sdk-scope
 * - host_wrong_major: host calls use major 2 of a module negotiated at 1
 * - ignores_instance: callbacks are served for any Kibana once 1 has called init
 *
 * Env: MANIFEST_PATH, KBN_SDK_SECRET, DEFECT. Listens on an ephemeral loopback port and prints
 * {"type":"ready","port":N} on stdout.
 */
const Crypto = require('crypto');
const Fs = require('fs');
const Http = require('http');

const manifest = JSON.parse(Fs.readFileSync(process.env.MANIFEST_PATH, 'utf8'));
const secret = Buffer.from(`Bearer ${process.env.KBN_SDK_SECRET}`);
const defect = process.env.DEFECT ?? '';
/** instanceId of each Kibana that called init, to the config it sent. */
const hosts = new Map();

const send = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const error = (res, status, code, message, details) =>
  send(res, status, { error: { code, message, statusCode: status, details } });
const authorized = (req) => {
  const presented = Buffer.from(req.headers.authorization ?? '');
  return presented.length === secret.length && Crypto.timingSafeEqual(presented, secret);
};
const readJson = (req) =>
  new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve(undefined);
      }
    });
  });

const satisfies = (served, needed) => {
  if (typeof served !== 'string') return false;
  const [sMajor, sMinor] = served.split('.').map(Number);
  const [nMajor, nMinor] = needed.split('.').map(Number);
  return sMajor === nMajor && sMinor >= nMinor;
};

async function init(req, res) {
  const body = await readJson(req);
  if (!body) return error(res, 400, 'bad_request', 'malformed body');
  if (body.pluginId !== manifest.id) return error(res, 503, 'incompatible', 'another plugin id');
  if (body.protocol !== 1) return error(res, 503, 'incompatible', `protocol ${body.protocol}`);
  for (const [name, needed] of Object.entries(manifest.needs)) {
    if (!satisfies(body.modules?.[name], needed)) {
      return error(
        res,
        503,
        'incompatible',
        `${name} ${body.modules?.[name]} does not satisfy ${needed}`
      );
    }
  }
  const instance = body.host?.info?.instanceId;
  const config = JSON.stringify(body.config ?? {});
  if (hosts.has(instance) && hosts.get(instance) !== config) {
    return error(res, 503, 'incompatible', 'init with another config');
  }
  hosts.set(instance, config);
  send(res, 200, { ok: true });
}

async function invoke(req, res) {
  const body = await readJson(req);
  if (!body) return error(res, 400, 'bad_request', 'malformed body');
  const known = defect === 'ignores_instance' ? hosts.size > 0 : hosts.has(body.host?.instanceId);
  if (!known) return error(res, 503, 'unavailable', 'not initialized for this Kibana instance');
  if (body.scope.deadline < Date.now()) return error(res, 504, 'timeout', 'past the deadline');
  if (!manifest.contributes.routes.some((route) => route.id === body.routeId)) {
    return error(res, 404, 'not_found', `no route ${body.routeId}`);
  }
  if (defect === 'route_500') return error(res, 500, 'internal_error', 'broken');
  const headers = { 'content-type': 'application/json', authorization: secret.toString() };
  if (defect !== 'host_no_scope_token') headers['kbn-sdk-scope'] = body.scope.token;
  const major = defect === 'host_wrong_major' ? 2 : 1;
  const license = await fetch(`${body.host.url}/v1/licensing@${major}/getLicense`, {
    method: 'POST',
    headers,
    body: '{}',
  });
  send(res, 200, { response: { statusCode: 200, body: { license: license.status } } });
}

const server = Http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/v1/health') {
    return send(res, 200, {
      status: 'ok',
      pluginId: manifest.id,
      version: manifest.version,
      protocol: 1,
      initialized: hosts.size > 0,
    });
  }
  const needsAuth = defect !== 'no_callback_auth' || req.url === '/v1/init';
  if (needsAuth && !authorized(req)) {
    res.setHeader('connection', 'close');
    return error(res, 401, 'unauthorized', 'unauthorized');
  }
  if (req.method === 'GET' && req.url === '/v1/manifest') return send(res, 200, manifest);
  if (req.method !== 'POST') return error(res, 404, 'not_found', req.url);
  if (req.url === '/v1/init') return init(req, res);
  if (req.url === '/v1/http.routes@1/invoke') return invoke(req, res);
  if (['/v1/start', '/v1/stop', '/v1/events'].includes(req.url)) {
    await readJson(req);
    return send(res, 200, { ok: true });
  }
  await readJson(req);
  error(res, 404, 'not_found', req.url);
});
server.listen(0, '127.0.0.1', () => {
  process.stdout.write(`${JSON.stringify({ type: 'ready', port: server.address().port })}\n`);
});
