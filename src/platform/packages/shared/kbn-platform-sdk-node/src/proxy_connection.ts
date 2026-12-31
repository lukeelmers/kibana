/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { BaseConnection } from '@elastic/elasticsearch';
import type {
  ConnectionRequestOptions,
  ConnectionRequestOptionsAsStream,
  ConnectionRequestParams,
  ConnectionRequestResponse,
  ConnectionRequestResponseAsStream,
} from '@elastic/elasticsearch';
import {
  PlatformSdkError,
  type ElasticsearchPrincipal,
  type ElasticsearchRequest,
} from '@kbn/platform-sdk';
import type { HostTransport } from './host_transport';

/** Internal headers set on child clients. The connection reads and strips them. */
export const AS_HEADER = 'x-kbn-sdk-as';
export const SCOPE_HEADER = 'x-kbn-sdk-scope';
/** elasticsearch 1.2 request options, as JSON (`{ projectRouting?, secondaryAuth? }`). */
export const OPTIONS_HEADER = 'x-kbn-sdk-es-options';

/** What the connection needs to make a host call for a scope. */
export interface ProxyCallContext {
  hostUrl: string;
  scopeToken: string;
  signal?: AbortSignal;
}

/** Returns the call context of an open scope. Throws `scope_closed` when the scope is not open. */
export type ProxyContextResolver = (scopeId: string) => ProxyCallContext;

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
export function createProxyConnectionClass(
  transport: HostTransport,
  resolve: ProxyContextResolver
): typeof BaseConnection {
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
      // Fail closed: a client without these headers must never fall back to a principal.
      const as = headerValue(params.headers, AS_HEADER) as ElasticsearchPrincipal | undefined;
      const scopeId = headerValue(params.headers, SCOPE_HEADER);
      if (!as || !scopeId) {
        throw new PlatformSdkError(
          'internal_error',
          'Elasticsearch client used without a scope; use scope.elasticsearch'
        );
      }
      const context = resolve(scopeId);
      const optionsHeader = headerValue(params.headers, OPTIONS_HEADER);
      const esOptions: Pick<ElasticsearchRequest, 'projectRouting' | 'secondaryAuth'> =
        optionsHeader ? JSON.parse(optionsHeader) : {};

      const response = await transport.call(
        'elasticsearch_v1_request',
        {
          as,
          method: params.method as ElasticsearchRequest['method'],
          path: params.path,
          querystring: parseQuerystring(params.querystring),
          ...toWireBody(params.body, headerValue(params.headers, 'content-type')),
          ...(esOptions.projectRouting ? { projectRouting: esOptions.projectRouting } : {}),
          ...(esOptions.secondaryAuth ? { secondaryAuth: true } : {}),
        },
        {
          hostUrl: context.hostUrl,
          scopeToken: context.scopeToken,
          signal: anySignal([context.signal, options.signal]),
        }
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
