/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { BaseConnection, Client, ClusterConnectionPool } from '@elastic/elasticsearch';
import type {
  ConnectionRequestOptions,
  ConnectionRequestOptionsAsStream,
  ConnectionRequestParams,
  ConnectionRequestResponse,
  ConnectionRequestResponseAsStream,
} from '@elastic/elasticsearch';
import type {
  ElasticsearchClient,
  ElasticsearchPrincipal,
  ElasticsearchRequest,
} from '@kbn/platform-sdk';
import type { HostTransport } from './host_transport';

/** Internal headers set on child clients. The connection reads and strips them. */
const AS_HEADER = 'x-kbn-sdk-as';
const SCOPE_HEADER = 'x-kbn-sdk-scope';

/** What the connection needs to make a host call for a scope (or unscoped, when no scope id). */
export interface ProxyCallContext {
  token: string;
  signal?: AbortSignal;
}

/** Returns the token and signal for a scope id, or a plugin token when `scopeId` is undefined. */
export type ProxyContextResolver = (scopeId: string | undefined) => ProxyCallContext;

function headerValue(headers: ConnectionRequestParams['headers'], name: string) {
  const value = headers?.[name];
  return Array.isArray(value) ? value[0] : value;
}

function parseQuerystring(querystring: string | undefined) {
  if (!querystring) {
    return undefined;
  }
  const result: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(querystring)) {
    result[key] = value;
  }
  return result;
}

function toWireBody(
  body: ConnectionRequestParams['body'],
  contentType: string | undefined
): Pick<ElasticsearchRequest, 'body' | 'bulkBody'> {
  if (body === undefined || body === null || body === '') {
    return {};
  }
  if (typeof body !== 'string' && !Buffer.isBuffer(body)) {
    throw new Error('streaming request bodies are not supported by the platform SDK proxy');
  }
  const text = body.toString();
  if (contentType?.includes('ndjson')) {
    return {
      bulkBody: text
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line)),
    };
  }
  return { body: JSON.parse(text) };
}

function anySignal(signals: Array<AbortSignal | undefined>) {
  const present = signals.filter((s): s is AbortSignal => s !== undefined);
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  return AbortSignal.any(present);
}

/**
 * Builds a connection class that sends every request through `elasticsearch_v1_request`.
 * The official client does serialization, typing and error classes as usual; only the network hop
 * is replaced, so a `ResponseError` from Elasticsearch looks exactly as it does in Kibana.
 */
function createProxyConnectionClass(transport: HostTransport, resolve: ProxyContextResolver) {
  return class PlatformSdkProxyConnection extends BaseConnection {
    request(
      params: ConnectionRequestParams,
      options: ConnectionRequestOptions
    ): Promise<ConnectionRequestResponse>;
    request(
      params: ConnectionRequestParams,
      options: ConnectionRequestOptionsAsStream
    ): Promise<ConnectionRequestResponseAsStream>;
    async request(
      params: ConnectionRequestParams,
      options: ConnectionRequestOptions | ConnectionRequestOptionsAsStream
    ): Promise<ConnectionRequestResponse | ConnectionRequestResponseAsStream> {
      if ('asStream' in options && options.asStream) {
        throw new Error('asStream is not supported by the platform SDK proxy');
      }
      const as = (headerValue(params.headers, AS_HEADER) ?? 'internalUser') as ElasticsearchPrincipal;
      const scopeId = headerValue(params.headers, SCOPE_HEADER);
      const context = resolve(scopeId);

      const response = await transport.call(
        'elasticsearch_v1_request',
        {
          as,
          method: params.method as ElasticsearchRequest['method'],
          path: params.path,
          querystring: parseQuerystring(params.querystring),
          ...toWireBody(params.body, headerValue(params.headers, 'content-type')),
        },
        { token: context.token, signal: anySignal([context.signal, options.signal]) }
      );

      // The client's product check expects this header. Kibana's own cluster client already did the
      // check against the real cluster, so the proxy vouches for it.
      const headers: Record<string, string> = {
        'x-elastic-product': 'Elasticsearch',
        ...response.headers,
      };
      let body: string;
      if (response.body === undefined) {
        body = '';
      } else if (typeof response.body === 'string') {
        body = response.body;
      } else {
        body = JSON.stringify(response.body);
        headers['content-type'] = 'application/json';
      }
      return { statusCode: response.statusCode, headers, body };
    }
  };
}

/**
 * The base client for a plugin runtime. Use `forScope` to get the clients handed to plugin code.
 */
export class ProxyElasticsearchClient {
  private readonly client: Client;

  constructor(transport: HostTransport, resolve: ProxyContextResolver) {
    this.client = new Client({
      // Never contacted: the connection class replaces the network hop.
      node: 'http://platform-sdk-proxy.invalid',
      Connection: createProxyConnectionClass(transport, resolve),
      ConnectionPool: ClusterConnectionPool,
      // The host's cluster client already retries, compresses and handles node failover.
      maxRetries: 0,
      compression: false,
      resurrectStrategy: 'none',
    });
  }

  /** Client acting as `as`, for `scopeId` (omit for unscoped internal user calls). */
  forScope(as: ElasticsearchPrincipal, scopeId?: string): ElasticsearchClient {
    return this.client.child({
      headers: { [AS_HEADER]: as, ...(scopeId ? { [SCOPE_HEADER]: scopeId } : {}) },
    });
  }
}
