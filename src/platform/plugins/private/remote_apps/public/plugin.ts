/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { CoreSetup, Plugin, PluginInitializerContext } from '@kbn/core/public';
import { DEFAULT_APP_CATEGORIES } from '@kbn/core/public';
import type { HostDescriptor } from '@kbn/platform-sdk-browser';
import type { RemoteAppsRegistry } from '../common';
import { REGISTRY_UI_SETTING } from '../common';
import { PROVIDED_SDK_MODULES } from './create_sdk';

export interface RemoteAppsPublicConfig {
  allowIncompatible: boolean;
}

export class RemoteAppsPlugin implements Plugin {
  constructor(private readonly context: PluginInitializerContext<RemoteAppsPublicConfig>) {}

  public setup(core: CoreSetup) {
    const registry = core.uiSettings.get<RemoteAppsRegistry | undefined>(REGISTRY_UI_SETTING);
    if (!registry?.manifests.length) {
      return {};
    }

    const { allowIncompatible } = this.context.config.get();
    const host: HostDescriptor = { sdk: PROVIDED_SDK_MODULES, shared: registry.sharedVersions };

    // Register from manifest data alone. No remote code is fetched until the app is mounted.
    for (const manifest of registry.manifests) {
      const { app } = manifest;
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
            return mountRemoteApp({ manifest, host, coreStart, params, allowIncompatible });
          },
        });
      } catch (error) {
        // e.g. the app id is already taken by a Kibana app; skip this remote only
        // eslint-disable-next-line no-console
        console.error(`Cannot register remote app [${manifest.id}]: ${error.message}`);
      }
    }

    return {};
  }

  public start() {
    return {};
  }
}
