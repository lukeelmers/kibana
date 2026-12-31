/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { CoreSetup, Plugin as KibanaPlugin, PluginInitializerContext } from '@kbn/core/server';
import type { PlatformSdkHostSetup } from '@kbn/platform-sdk-host-plugin/server';
import { manifest } from './manifest';

interface GrokdebuggerServerPluginDependencies {
  platformSdkHost: PlatformSdkHostSetup;
}

/**
 * Thin shim: the server side is a platform SDK plugin (see `sdk_plugin.ts`). Kibana registers it
 * from the manifest; where its code runs is decided by `platformSdkHost.placement.grokdebugger`.
 */
export class Plugin implements KibanaPlugin<void, void, GrokdebuggerServerPluginDependencies> {
  constructor(private readonly initContext: PluginInitializerContext) {}

  setup(coreSetup: CoreSetup, plugins: GrokdebuggerServerPluginDependencies) {
    plugins.platformSdkHost.registerPlugin({
      manifest,
      // The routes stay owned by grokdebugger and its logs stay under plugins.grokdebugger.
      router: coreSetup.http.createRouter(),
      logger: this.initContext.logger.get(),
      load: async () => (await import('./sdk_plugin')).grokdebuggerPlugin,
      entry: require.resolve('./process_entry'),
    });
  }

  start() {}
  stop() {}
}
