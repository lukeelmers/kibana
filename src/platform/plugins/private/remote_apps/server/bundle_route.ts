/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { readFile } from 'fs/promises';
import { extname, resolve, sep } from 'path';
import mime from 'mime-types';
import { schema } from '@kbn/config-schema';
import type { IRouter } from '@kbn/core/server';
import { BUNDLE_ROUTE_PREFIX } from '../common';
import type { LoadedRemoteApp } from './read_remote_apps';

const IMMUTABLE = 'public, max-age=31536000, immutable';

/**
 * Serves the files of each remote's bundle directory from the Kibana origin, so
 * remote bundles load without CSP changes. The remote's version is part of the
 * URL, so files can be cached forever in production.
 */
export function registerBundleRoute(
  router: IRouter,
  apps: LoadedRemoteApp[],
  { immutableCaching }: { immutableCaching: boolean }
) {
  const appsById = new Map(apps.map((app) => [app.manifest.id, app]));

  router.get(
    {
      path: `${BUNDLE_ROUTE_PREFIX}/{appId}/{version}/{file*}`,
      security: {
        authz: {
          enabled: false,
          reason: 'Serves static remote app bundle files, like the core /bundles routes',
        },
      },
      options: { access: 'public', httpResource: true, excludeFromOAS: true },
      validate: {
        params: schema.object({
          appId: schema.string(),
          version: schema.string(),
          file: schema.string(),
        }),
      },
    },
    async (context, request, response) => {
      const { appId, version, file } = request.params;
      const app = appsById.get(appId);
      if (!app || app.manifest.version !== version) {
        return response.notFound();
      }

      const path = resolve(app.dir, file);
      if (!path.startsWith(app.dir + sep)) {
        return response.notFound();
      }

      let body: Buffer;
      try {
        body = await readFile(path);
      } catch (error) {
        return response.notFound();
      }

      return response.ok({
        body,
        headers: {
          'content-type': mime.contentType(extname(path)) || 'application/octet-stream',
          'cache-control': immutableCaching ? IMMUTABLE : 'no-cache',
        },
      });
    }
  );
}
