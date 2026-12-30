/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { errors } from '@elastic/elasticsearch';
import type { CoreStart } from '@kbn/core/server';
import type { LicensingPluginStart } from '@kbn/licensing-plugin/server';
import {
  HOST_OPERATIONS,
  LOG_LEVELS,
  PlatformSdkError,
  type CurrentUser,
  type ElasticsearchRequest,
  type ElasticsearchResponse,
  type HostDescriptor,
  type HostOperationId,
  type HostOperationTypes,
  type LogRecord,
  type PluginManifest,
  type SdkTokenClaims,
} from '@kbn/platform-sdk';
import { decodeTokenUnverified, verifyToken } from '@kbn/platform-sdk-node';
import { toLicenseSnapshot } from '../license';
import type { HostScope, ScopeStore } from '../scopes';

/** Response headers from Elasticsearch passed back to the plugin. */
const FORWARDED_ES_HEADERS = ['content-type', 'warning', 'x-elastic-product'];

export interface DispatchTarget {
  manifest: PluginManifest;
  secret: string;
  relog(record: LogRecord): void;
}

export interface DispatcherDeps {
  getTarget(pluginId: string): DispatchTarget | undefined;
  scopes: ScopeStore;
  getCoreStart(): CoreStart | undefined;
  getLicensing(): LicensingPluginStart | undefined;
  descriptor: HostDescriptor;
}

interface CallContext {
  claims: SdkTokenClaims;
  target: DispatchTarget;
  scope?: HostScope;
  signal?: AbortSignal;
}

/**
 * Serves host operations (`spec/host.openapi.yaml`). Used by the HTTP listener and, directly, by
 * the in-process backend. It authenticates the token, enforces `needs`, resolves the scope id to the
 * stored Kibana request, and runs the module adapter with Kibana's real services.
 */
export class HostApiDispatcher {
  constructor(private readonly deps: DispatcherDeps) {}

  async dispatch<K extends HostOperationId>(
    operationId: K,
    body: HostOperationTypes[K]['request'],
    token: string | undefined,
    signal?: AbortSignal
  ): Promise<HostOperationTypes[K]['response']> {
    const context = this.authenticate(operationId, token, signal);
    switch (operationId) {
      case 'host_getDescriptor':
        return this.deps.descriptor as HostOperationTypes[K]['response'];
      case 'logging_v1_write':
        return this.loggingWrite(context, body as HostOperationTypes['logging_v1_write']['request']) as HostOperationTypes[K]['response'];
      case 'elasticsearch_v1_request':
        return (await this.elasticsearchRequest(
          context,
          body as ElasticsearchRequest
        )) as HostOperationTypes[K]['response'];
      case 'licensing_v1_getLicense':
        return (await this.getLicense()) as HostOperationTypes[K]['response'];
      case 'identity_v1_getCurrentUser':
        return this.getCurrentUser(context) as HostOperationTypes[K]['response'];
      default:
        throw new PlatformSdkError('not_found', `unknown operation ${operationId}`);
    }
  }

  private authenticate(
    operationId: HostOperationId,
    token: string | undefined,
    signal: AbortSignal | undefined
  ): CallContext {
    const operation = HOST_OPERATIONS[operationId];
    if (!operation) {
      throw new PlatformSdkError('not_found', `unknown operation ${operationId}`);
    }
    if (!token) {
      throw new PlatformSdkError('unauthorized', 'missing bearer token');
    }
    const pluginId = decodeTokenUnverified(token)?.pluginId;
    const target = typeof pluginId === 'string' ? this.deps.getTarget(pluginId) : undefined;
    if (!target || !pluginId) {
      throw new PlatformSdkError('unauthorized', 'token does not name a registered plugin');
    }
    const claims = verifyToken(token, target.secret, {
      pluginId,
      scope: operation.auth === 'scope' ? 'required' : 'any',
    });

    if ('module' in operation) {
      const needed = target.manifest.needs[operation.module.name];
      if (needed !== operation.module.major) {
        throw new PlatformSdkError(
          'forbidden',
          needed === undefined
            ? `plugin "${pluginId}" does not list module "${operation.module.name}" in needs`
            : `plugin "${pluginId}" needs ${operation.module.name}@${needed}, not @${operation.module.major}`
        );
      }
    }

    const scope = claims.scopeId ? this.deps.scopes.getScope(claims.scopeId, pluginId) : undefined;
    const signals = [signal, scope?.controller.signal].filter(
      (s): s is AbortSignal => s !== undefined
    );
    return {
      claims,
      target,
      scope,
      signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],
    };
  }

  private coreStart() {
    const coreStart = this.deps.getCoreStart();
    if (!coreStart) {
      throw new PlatformSdkError('unavailable', 'Kibana has not started yet');
    }
    return coreStart;
  }

  private loggingWrite(
    { target }: CallContext,
    { records }: HostOperationTypes['logging_v1_write']['request']
  ) {
    if (!Array.isArray(records)) {
      throw new PlatformSdkError('bad_request', '"records" must be an array');
    }
    let accepted = 0;
    for (const record of records.slice(0, 1000)) {
      if (record && typeof record.message === 'string' && LOG_LEVELS.includes(record.level)) {
        target.relog(record);
        accepted++;
      }
    }
    return { accepted };
  }

  private async elasticsearchRequest(
    { scope, signal }: CallContext,
    request: ElasticsearchRequest
  ): Promise<ElasticsearchResponse> {
    if (typeof request?.path !== 'string' || !request.path.startsWith('/')) {
      throw new PlatformSdkError('bad_request', '"path" must start with "/"');
    }
    if (request.as !== 'currentUser' && request.as !== 'internalUser') {
      throw new PlatformSdkError('bad_request', '"as" must be "currentUser" or "internalUser"');
    }
    if (request.as === 'currentUser' && !scope) {
      throw new PlatformSdkError('unauthorized', 'as: currentUser requires a scope token');
    }
    const clusterClient = this.coreStart().elasticsearch.client;
    const client =
      request.as === 'currentUser'
        ? clusterClient.asScoped(scope!.request).asCurrentUser
        : clusterClient.asInternalUser;

    try {
      const result = await client.transport.request(
        {
          method: request.method,
          path: request.path,
          querystring: request.querystring,
          ...(request.bulkBody ? { bulkBody: request.bulkBody as any[] } : {}),
          ...(request.body !== undefined ? { body: request.body as any } : {}),
        },
        { meta: true, signal }
      );
      return {
        statusCode: result.statusCode ?? 200,
        headers: pickHeaders(result.headers),
        ...(request.method === 'HEAD' ? {} : { body: result.body }),
      };
    } catch (error) {
      if (error instanceof errors.ResponseError) {
        return {
          statusCode: error.meta.statusCode ?? 500,
          headers: pickHeaders(error.meta.headers),
          ...(request.method === 'HEAD' ? {} : { body: error.meta.body }),
        };
      }
      if (error instanceof errors.RequestAbortedError || signal?.aborted) {
        throw new PlatformSdkError('aborted', 'Elasticsearch request was aborted');
      }
      if (error instanceof errors.TimeoutError) {
        throw new PlatformSdkError('timeout', `Elasticsearch request timed out: ${error.message}`);
      }
      throw new PlatformSdkError('upstream_error', `Elasticsearch request failed: ${error.message}`);
    }
  }

  private async getLicense() {
    const licensing = this.deps.getLicensing();
    if (!licensing) {
      throw new PlatformSdkError('not_available', 'the licensing plugin is not enabled');
    }
    return { license: toLicenseSnapshot(await licensing.getLicense()) };
  }

  private getCurrentUser({ scope }: CallContext): { user: CurrentUser | null } {
    const user = this.coreStart().security.authc.getCurrentUser(scope!.request);
    if (!user) {
      return { user: null };
    }
    return {
      user: {
        username: user.username,
        roles: [...user.roles],
        full_name: user.full_name ?? null,
        email: user.email ?? null,
        enabled: user.enabled,
        ...(user.profile_uid ? { profile_uid: user.profile_uid } : {}),
        authentication_realm: { ...user.authentication_realm },
        lookup_realm: { ...user.lookup_realm },
        authentication_provider: {
          name: user.authentication_provider.name,
          type: user.authentication_provider.type,
        },
        authentication_type: user.authentication_type,
        ...(user.api_key ? { api_key: { id: user.api_key.id, name: user.api_key.name } } : {}),
        elastic_cloud_user: user.elastic_cloud_user,
      },
    };
  }
}

function pickHeaders(headers: Record<string, unknown> | undefined | null) {
  const picked: Record<string, string> = {};
  for (const name of FORWARDED_ES_HEADERS) {
    const value = headers?.[name];
    if (value !== undefined && value !== null) {
      picked[name] = Array.isArray(value) ? value.join(', ') : String(value);
    }
  }
  return picked;
}
