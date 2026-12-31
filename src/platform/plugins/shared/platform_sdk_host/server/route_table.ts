/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { Server, type RouteDefMethods } from '@hapi/hapi';
import type { IRouter } from '@kbn/core/server';

/**
 * The routes Kibana will hand to hapi at HTTP start, as far as this host can see them, so an SDK
 * route that hapi would refuse is found before it is registered. hapi throws on a conflicting
 * route when Kibana's HTTP server starts, outside any plugin's control, and Kibana does not boot.
 *
 * It asks hapi itself: a server that never listens holds the same routes, and `server.route`
 * throws exactly where Kibana's would (same paths, same parameter and wildcard rules, same case
 * sensitivity). It sees the routes of the routers it is seeded with (the host's own router and the
 * routers of the Kibana shells that registered SDK plugins) and every SDK route. Routes of other
 * Kibana plugins and of core are not visible from a plugin; the route ownership rule
 * (`/api/<id>`, `/internal/<id>`) keeps untrusted manifests away from them.
 */
export class RouteTable {
  private readonly shadow = new Server({ autoListen: false });
  private readonly owners = new Map<string, string>();

  /** Adds the routes already registered on `router` (by Kibana plugins, not the SDK). */
  seed(router: IRouter, owner: string) {
    for (const route of router.getRoutes()) {
      this.claim(route.method, route.path, owner);
    }
  }

  /**
   * Takes `method path` for `owner`. Returns undefined when it was free, or why hapi would refuse
   * it (a conflict names the route's owner when this table knows it).
   */
  claim(method: string, path: string, owner: string): string | undefined {
    try {
      this.shadow.route({ method: method as RouteDefMethods, path, handler: () => null });
    } catch (error) {
      const conflict = /conflicts with existing (.*)$/.exec(error.message);
      if (conflict) {
        const holder = this.owners.get(`${method.toLowerCase()} ${conflict[1]}`);
        return `conflicts with ${method.toUpperCase()} ${conflict[1]}${holder ? ` (${holder})` : ''}`;
      }
      return error.message;
    }
    this.owners.set(`${method.toLowerCase()} ${path}`, owner);
    return undefined;
  }
}
