/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { schema } from '@kbn/config-schema';
import type { IRouter } from '@kbn/core/server';
import { BUNDLE_ROUTE_PREFIX } from '../common';
import type { LoadedRemoteApp } from './load_remote_apps';

// Every URL contains the build id (a hash of the files), so a file at a URL never changes.
// `private`: the route is authenticated, so shared caches must not keep it.
const IMMUTABLE = 'private, max-age=31536000, immutable';

/**
 * Serves the files each remote's manifest lists, from memory, on the Kibana origin (so no CSP
 * change is needed for same-origin bundles). Anything else is a 404: other files in the
 * directory, dotfiles, paths with separators, a wrong version or build id.
 */
export function registerBundleRoute(
  router: IRouter,
  apps: LoadedRemoteApp[],
  { immutableCaching }: { immutableCaching: boolean }
) {
  const appsById = new Map(apps.map((app) => [app.manifest.id, app]));

  router.get(
    {
      path: `${BUNDLE_ROUTE_PREFIX}/{appId}/{version}/{buildId}/{file}`,
      security: {
        authz: {
          enabled: false,
          reason: 'Serves static remote app bundle files, like the core /bundles routes',
        },
      },
      options: { access: 'public', httpResource: true, excludeFromOAS: true },
      validate: {
        params: schema.object({
          appId: schema.string({ maxLength: 256 }),
          version: schema.string({ maxLength: 256 }),
          buildId: schema.string({ maxLength: 64 }),
          file: schema.string({ maxLength: 256 }),
        }),
      },
    },
    async (context, request, response) => {
      const { appId, version, buildId, file } = request.params;
      const app = appsById.get(appId);
      const served = app?.files.get(file);
      if (!app || !served || app.manifest.version !== version || app.buildId !== buildId) {
        return response.notFound();
      }
      return response.ok({
        body: served.body,
        headers: {
          'content-type': served.contentType,
          'cache-control': immutableCaching ? IMMUTABLE : 'no-cache',
          'x-content-type-options': 'nosniff',
        },
      });
    }
  );
}
