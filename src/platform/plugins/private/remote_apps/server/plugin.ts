/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { isDeepStrictEqual } from 'util';
import { schema } from '@kbn/config-schema';
import type { CoreSetup, Plugin, PluginInitializerContext } from '@kbn/core/server';
import type { RemoteAppsRegistry } from '../common';
import { REGISTRY_UI_SETTING } from '../common';
import type { RemoteAppsConfig } from './config';
import { loadRemoteApps } from './load_remote_apps';
import { registerBundleRoute } from './bundle_route';

/**
 * A schema that accepts only `value`. Core validates every write against the setting's schema
 * and drops stored values that fail it when settings are read, so the registered value is the
 * only one that can ever be read back.
 */
export const onlyValue = (value: RemoteAppsRegistry) =>
  schema.any({
    validate: (candidate) =>
      isDeepStrictEqual(candidate, value)
        ? undefined
        : `${REGISTRY_UI_SETTING} is set by the Kibana server and cannot be changed`,
  });

export class RemoteAppsPlugin implements Plugin {
  constructor(private readonly context: PluginInitializerContext<RemoteAppsConfig>) {}

  public setup(core: CoreSetup) {
    const { paths, allowIncompatible } = this.context.config.get();
    // With no remotes configured the plugin does nothing at all: no route, no setting.
    if (paths.length === 0) {
      return {};
    }

    const logger = this.context.logger.get();
    const apps = loadRemoteApps(paths, logger);
    if (apps.length === 0) {
      return {};
    }
    if (allowIncompatible.length > 0) {
      logger.warn(
        `remoteApps.allowIncompatible is set: [${allowIncompatible.join(
          ', '
        )}] will be mounted even if they are not compatible with this Kibana`
      );
    }

    registerBundleRoute(core.http.createRouter(), apps, {
      immutableCaching: this.context.env.mode.prod,
    });

    const registry: RemoteAppsRegistry = {
      remotes: apps.map(({ manifest, buildId }) => ({ manifest, buildId })),
      allowIncompatible,
    };
    core.uiSettings.register({
      [REGISTRY_UI_SETTING]: {
        readonly: true,
        readonlyMode: 'strict',
        value: registry,
        schema: onlyValue(registry),
      },
    });

    return {};
  }

  public start() {
    return {};
  }
}
