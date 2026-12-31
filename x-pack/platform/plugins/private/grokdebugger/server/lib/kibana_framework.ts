/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { i18n } from '@kbn/i18n';

import type {
  LocalValidator,
  PluginImplementation,
  RouteHandler,
  Scope,
} from '@kbn/platform-sdk-node';

interface GrokDebuggerRouteConfig<Params, Query, Body> {
  /** Route id declared in `server/manifest.ts`. */
  id: string;
  validate?: {
    params?: LocalValidator<Params>;
    query?: LocalValidator<Query>;
    body?: LocalValidator<Body>;
  };
}

/**
 * Collects the route implementations of the SDK plugin and wraps each with the license check. The
 * name is kept from the pre-port code (it wrapped Kibana's router then) to keep the diff small.
 */
export class KibanaFramework {
  public readonly routes: NonNullable<PluginImplementation['routes']> = {};

  private hasActiveLicense(scope: Scope) {
    if (!scope.license) {
      // The host sends a license snapshot in every scope of a plugin that needs `licensing`.
      throw new Error(
        'The request scope has no license snapshot; the manifest must need licensing'
      );
    }
    return scope.license.isActive;
  }

  public registerRoute<Params = unknown, Query = unknown, Body = unknown>(
    config: GrokDebuggerRouteConfig<Params, Query, Body>,
    handler: RouteHandler<Params, Query, Body>
  ) {
    // Automatically wrap all route registrations with license checking
    const wrappedHandler: RouteHandler<Params, Query, Body> = async (request, scope, response) => {
      if (this.hasActiveLicense(scope)) {
        return await handler(request, scope, response);
      } else {
        return response.forbidden({
          body: i18n.translate('xpack.grokDebugger.serverInactiveLicenseError', {
            defaultMessage: 'The Grok Debugger tool requires an active license.',
          }),
        });
      }
    };

    this.routes[config.id] = { validate: config.validate, handler: wrappedHandler };
  }
}
