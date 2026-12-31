/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { errors } from '@elastic/elasticsearch';
import {
  ELASTICSEARCH_METHODS,
  ELASTICSEARCH_RESPONSE_HEADERS,
  PlatformSdkError,
  type ElasticsearchRequest,
} from '@kbn/platform-sdk';
import { defineOperation, type HostModule } from './types';

export const INTERNAL_USER_PERMISSION = 'elasticsearch.internalUser';
export const SECURITY_PERMISSION = 'elasticsearch.security';

/**
 * elasticsearch@1.2, proxy mode: the host runs the request with Kibana's cluster client.
 * - `as: currentUser` needs a request scope and uses the end user's credentials, which stay here.
 * - `as: internalUser` needs the `elasticsearch.internalUser` permission. PoC-grade: it runs as the
 *   Kibana system user. The target design is a restricted credential owned by the plugin.
 * - `as: taskUser` (1.1) needs a task scope whose task has an API key: it runs as that key, from the
 *   fake request Task Manager built, which stays here. Anywhere else it is `not_available`.
 * - `projectRouting` (1.2): core's `asScoped(request, { projectRouting })` for `currentUser` and
 *   `taskUser`. `secondaryAuth` (1.2): core's `asSecondaryAuthUser` (Kibana's internal user, with the
 *   scope's user or task key as secondary authorization); needs `elasticsearch.internalUser`.
 * - Security-sensitive endpoint families (`restrictedEndpoint`) need `elasticsearch.security`,
 *   whatever `as` is.
 * Only method, path, querystring and body reach Elasticsearch; the plugin cannot set headers.
 */
export const elasticsearchModule: HostModule = {
  name: 'elasticsearch',
  operations: [
    defineOperation({
      operationId: 'elasticsearch_v1_request',
      scope: (body) => (body?.as === 'currentUser' ? 'request' : 'any'),
      permission: (body) =>
        body?.as === 'internalUser' || body?.secondaryAuth === true
          ? INTERNAL_USER_PERMISSION
          : undefined,
      features: (body) => [
        ...(body?.as === 'taskUser' ? (['esTaskUser'] as const) : []),
        ...(body?.projectRouting !== undefined ? (['esProjectRouting'] as const) : []),
        ...(body?.secondaryAuth !== undefined ? (['esSecondaryAuth'] as const) : []),
      ],
      handler: async ({ plugin, scope, signal, services }, body) => {
        const request = validateRequest(body);
        const restricted = restrictedEndpoint(request.method, request.path);
        if (restricted && !plugin.hasPermission(SECURITY_PERMISSION)) {
          throw new PlatformSdkError(
            'forbidden',
            `${request.method} ${request.path} is a ${restricted} endpoint: it needs the ` +
              `"${SECURITY_PERMISSION}" permission`
          );
        }
        if (request.as === 'taskUser' && !scope.taskRequest) {
          throw new PlatformSdkError(
            'not_available',
            'as taskUser needs the scope of a task run whose task has credentials'
          );
        }
        const clusterClient = services.coreStart().elasticsearch.client;
        const routing = request.projectRouting
          ? request.projectRouting.mode === 'space'
            ? { projectRouting: 'space' as const }
            : { projectRouting: 'expression' as const, value: request.projectRouting.value }
          : undefined;
        let client;
        if (request.as === 'internalUser') {
          client = clusterClient.asInternalUser;
        } else {
          const scopeable = request.as === 'currentUser' ? scope.request! : scope.taskRequest!;
          const scoped = routing
            ? clusterClient.asScoped(scopeable, routing)
            : clusterClient.asScoped(scopeable);
          client = request.secondaryAuth ? scoped.asSecondaryAuthUser : scoped.asCurrentUser;
        }
        const isHead = request.method === 'HEAD';
        try {
          const result = await client.transport.request(
            {
              method: request.method,
              path: request.path,
              ...(request.querystring ? { querystring: request.querystring } : {}),
              ...(request.bulkBody ? { bulkBody: request.bulkBody as any[] } : {}),
              ...(request.body !== undefined ? { body: request.body as any } : {}),
            },
            { meta: true, signal }
          );
          return {
            statusCode: result.statusCode ?? 200,
            headers: pickHeaders(result.headers),
            ...(isHead ? {} : { body: result.body }),
          };
        } catch (error) {
          if (error instanceof errors.ResponseError) {
            return {
              statusCode: error.meta.statusCode ?? 500,
              headers: pickHeaders(error.meta.headers),
              ...(isHead ? {} : { body: error.meta.body }),
            };
          }
          if (error instanceof errors.RequestAbortedError || signal.aborted) {
            throw new PlatformSdkError('aborted', 'Elasticsearch request was aborted');
          }
          if (error instanceof errors.TimeoutError) {
            throw new PlatformSdkError(
              'timeout',
              `Elasticsearch request timed out: ${error.message}`
            );
          }
          throw new PlatformSdkError(
            'upstream_error',
            `Elasticsearch request failed: ${error.message}`
          );
        }
      },
    }),
  ],
};

const READ_METHODS = ['GET', 'HEAD'];

/**
 * The family of a security-sensitive endpoint, or undefined. These need `elasticsearch.security`
 * with any `as`, because each one either mints or reads credentials, changes who can do what, or
 * can destroy or exfiltrate the deployment's data beyond the plugin's own:
 * - `_security/**` (and the 7.x `_xpack/security/**`): users, roles, role mappings, API keys
 *   (create, grant, invalidate, query), service tokens, OAuth2 tokens, SAML/OIDC, application
 *   privileges, enrollment, user profiles, security settings. Read-only self checks stay open:
 *   `_security/_authenticate`, `_security/user/_has_privileges`, `_security/user/_privileges`.
 * - `_snapshot/**`, `_slm/**`: repositories write to arbitrary storage (exfiltration), and restore
 *   can overwrite any index, including system indices.
 * - writes to `_cluster/settings` (remote clusters for exfiltration, security-relevant settings) and
 *   `_cluster/voting_config_exclusions` (cluster membership).
 * - writes to `_license/**` (changes the features of the whole deployment).
 * - `_nodes/**`/reload_secure_settings (keystore) and `_nodes/**`/shutdown (takes nodes down).
 * - `_fleet/secret/**`, `_connector/_secret/**`: stored third-party credentials.
 * Matching is on the decoded, case-folded path with empty segments removed, so encodings and extra
 * slashes do not get around it (`validateRequest` refuses `.` and `..` segments).
 */
export function restrictedEndpoint(method: string, path: string): string | undefined {
  const s = pathSegments(path);
  const write = !READ_METHODS.includes(method);
  if (s[0] === '_security') {
    const selfCheck =
      s.length === 2 && s[1] === '_authenticate'
        ? true
        : s.length === 3 && s[1] === 'user' && ['_has_privileges', '_privileges'].includes(s[2]);
    return selfCheck ? undefined : 'security management';
  }
  if (s[0] === '_xpack' && s[1] === 'security') return 'security management';
  if (s[0] === '_snapshot' || s[0] === '_slm') return 'snapshot';
  if (s[0] === '_cluster' && write && ['settings', 'voting_config_exclusions'].includes(s[1])) {
    return 'cluster settings';
  }
  if (s[0] === '_license' && write) return 'license';
  if (s[0] === '_nodes' && (s.includes('reload_secure_settings') || s.includes('shutdown'))) {
    return 'node management';
  }
  if ((s[0] === '_fleet' && s[1] === 'secret') || (s[0] === '_connector' && s[1] === '_secret')) {
    return 'stored secret';
  }
  return undefined;
}

/** Decoded (up to 3 times), lower-cased path segments without the query and empty segments. */
function pathSegments(path: string) {
  let decoded = path.split(/[?#]/)[0];
  for (let i = 0; i < 3; i++) {
    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      break;
    }
    if (next === decoded) break;
    decoded = next.split(/[?#]/)[0];
  }
  return decoded
    .toLowerCase()
    .split(/[/\\]/)
    .filter((segment) => segment.length > 0);
}

function validateRequest(body: ElasticsearchRequest): ElasticsearchRequest {
  const fail = (message: string): never => {
    throw new PlatformSdkError('bad_request', message);
  };
  if (body?.as !== 'currentUser' && body?.as !== 'internalUser' && body?.as !== 'taskUser') {
    fail('"as" must be "currentUser", "internalUser" or "taskUser"');
  }
  if (!(ELASTICSEARCH_METHODS as readonly string[]).includes(body.method)) {
    fail(`"method" must be one of ${ELASTICSEARCH_METHODS.join(', ')}`);
  }
  if (typeof body.path !== 'string' || !body.path.startsWith('/')) {
    fail('"path" must be a string starting with "/"');
  }
  if (pathSegments(body.path).some((segment) => segment === '.' || segment === '..')) {
    fail('"path" must not contain "." or ".." segments');
  }
  if (body.projectRouting !== undefined) {
    const routing = body.projectRouting;
    const valid =
      typeof routing === 'object' &&
      routing !== null &&
      (routing.mode === 'space' ||
        (routing.mode === 'expression' &&
          typeof routing.value === 'string' &&
          routing.value.length > 0 &&
          routing.value.length <= 1024));
    if (!valid) {
      fail('"projectRouting" must be { mode: "space" } or { mode: "expression", value: <string> }');
    }
    if (body.as === 'internalUser') {
      fail('"projectRouting" applies to currentUser and taskUser (internalUser is origin only)');
    }
  }
  if (body.secondaryAuth !== undefined) {
    if (typeof body.secondaryAuth !== 'boolean') fail('"secondaryAuth" must be a boolean');
    if (body.secondaryAuth && body.as === 'internalUser') {
      fail('"secondaryAuth" applies to currentUser and taskUser');
    }
  }
  const known = [
    'as',
    'method',
    'path',
    'querystring',
    'body',
    'bulkBody',
    'projectRouting',
    'secondaryAuth',
  ];
  const unknown = Object.keys(body).filter((key) => !known.includes(key));
  if (unknown.length > 0) fail(`unknown fields: ${unknown.join(', ')}`);
  if (body.querystring !== undefined) {
    const valid =
      typeof body.querystring === 'object' &&
      body.querystring !== null &&
      !Array.isArray(body.querystring) &&
      Object.values(body.querystring).every((value) =>
        ['string', 'number', 'boolean'].includes(typeof value)
      );
    if (!valid) fail('"querystring" values must be strings, numbers or booleans');
  }
  if (body.bulkBody !== undefined && (!Array.isArray(body.bulkBody) || body.body !== undefined)) {
    fail('"bulkBody" must be an array and cannot be combined with "body"');
  }
  return body;
}

function pickHeaders(headers: Record<string, unknown> | undefined | null) {
  const picked: Record<string, string> = {};
  for (const name of ELASTICSEARCH_RESPONSE_HEADERS) {
    const value = headers?.[name];
    if (value !== undefined && value !== null) {
      picked[name] = Array.isArray(value) ? value.join(', ') : String(value);
    }
  }
  return picked;
}
