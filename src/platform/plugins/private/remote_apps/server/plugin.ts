/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { schema } from '@kbn/config-schema';
import type { CoreSetup, Plugin, PluginInitializerContext } from '@kbn/core/server';
import type { RemoteAppsRegistry } from '../common';
import { REGISTRY_UI_SETTING } from '../common';
import type { RemoteAppsConfig } from './config';
import { readRemoteApps } from './read_remote_apps';
import { registerBundleRoute } from './bundle_route';
import { getSharedVersions } from './shared_versions';

export class RemoteAppsPlugin implements Plugin {
  constructor(private readonly context: PluginInitializerContext<RemoteAppsConfig>) {}

  public setup(core: CoreSetup) {
    const { paths } = this.context.config.get();
    const apps = readRemoteApps(paths, this.context.logger.get());

    registerBundleRoute(core.http.createRouter(), apps, {
      immutableCaching: this.context.env.mode.prod,
    });

    const registry: RemoteAppsRegistry = {
      sharedVersions: getSharedVersions(),
      manifests: apps.map((app) => app.manifest),
    };
    core.uiSettings.register({
      [REGISTRY_UI_SETTING]: {
        readonly: true,
        readonlyMode: 'strict',
        value: registry,
        schema: schema.object({}, { unknowns: 'allow' }),
      },
    });

    return {};
  }

  public start() {
    return {};
  }
}
