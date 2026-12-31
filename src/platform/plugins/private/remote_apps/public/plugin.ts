/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { CoreSetup, Plugin } from '@kbn/core/public';
import { DEFAULT_APP_CATEGORIES } from '@kbn/core/public';
import { readRegistry } from './read_registry';

export class RemoteAppsPlugin implements Plugin {
  public setup(core: CoreSetup) {
    // Register from validated manifest data alone. No remote code is fetched until the app is
    // mounted.
    for (const { manifest, buildId, allowIncompatible } of readRegistry(core.uiSettings)) {
      const { app } = manifest.contributes;
      try {
        core.application.register({
          id: app.id,
          title: app.title,
          euiIconType: app.euiIconType,
          category: app.category ? DEFAULT_APP_CATEGORIES[app.category] : undefined,
          order: app.order,
          visibleIn: app.visibleIn,
          mount: async (params) => {
            const [[coreStart], { mountRemoteApp }] = await Promise.all([
              core.getStartServices(),
              import('./mount_remote_app'),
            ]);
            return mountRemoteApp({ manifest, buildId, coreStart, params, allowIncompatible });
          },
        });
      } catch (error) {
        // e.g. the app id is already taken by a Kibana app; skip this remote only
        // eslint-disable-next-line no-console
        console.error(`[remoteApps] cannot register remote app [${manifest.id}]: ${error.message}`);
      }
    }
    return {};
  }

  public start() {
    return {};
  }
}
