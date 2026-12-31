/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { Client, ClusterConnectionPool } from '@elastic/elasticsearch';
import type { ElasticsearchPrincipal, ElasticsearchProjectRouting } from '@kbn/platform-sdk';
import type { ElasticsearchClient } from './define_plugin';
import type { HostTransport } from './host_transport';
import {
  AS_HEADER,
  OPTIONS_HEADER,
  SCOPE_HEADER,
  createProxyConnectionClass,
  type ProxyContextResolver,
} from './proxy_connection';

export type { ProxyCallContext, ProxyContextResolver } from './proxy_connection';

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

  /**
   * Client acting as `as` in the scope `scopeId`, optionally with elasticsearch 1.2 options
   * (cross-project routing, secondary authorization).
   */
  forScope(
    as: ElasticsearchPrincipal,
    scopeId: string,
    options: ElasticsearchClientOptions = {}
  ): ElasticsearchClient {
    const hasOptions = options.projectRouting !== undefined || options.secondaryAuth === true;
    return this.client.child({
      headers: {
        [AS_HEADER]: as,
        [SCOPE_HEADER]: scopeId,
        ...(hasOptions ? { [OPTIONS_HEADER]: JSON.stringify(options) } : {}),
      },
    });
  }
}

/** elasticsearch 1.2 options of a client (see `ElasticsearchRequest`). */
export interface ElasticsearchClientOptions {
  /** Cross-project search routing, as core's `asScoped(request, { projectRouting })`. */
  projectRouting?: ElasticsearchProjectRouting;
  /**
   * Kibana's internal user with the scope's user (or task key) as secondary authorization, as
   * core's `asSecondaryAuthUser`. Needs `elasticsearch.internalUser`.
   */
  secondaryAuth?: boolean;
}
