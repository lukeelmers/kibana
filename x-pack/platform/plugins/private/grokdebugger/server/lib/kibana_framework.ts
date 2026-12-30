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
  RequestScope,
  RouteHandler,
} from '@kbn/platform-sdk';

interface GrokDebuggerRouteConfig<Params, Query, Body> {
  /** Route id declared in `server/manifest.ts`. */
  id: string;
  validate?: {
    params?: LocalValidator<Params>;
    query?: LocalValidator<Query>;
    body?: LocalValidator<Body>;
  };
}

export class KibanaFramework {
  public readonly routes: NonNullable<PluginImplementation['routes']> = {};

  private hasActiveLicense(scope: RequestScope) {
    if (!scope.license) {
      throw new Error(
        "Please set license information in the plugin's setup method before trying to check the status"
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
