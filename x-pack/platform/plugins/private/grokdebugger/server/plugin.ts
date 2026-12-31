/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { CoreSetup, Plugin as KibanaPlugin, PluginInitializerContext } from '@kbn/core/server';
import type { PlatformSdkHostSetup } from '@kbn/platform-sdk-host-plugin/server';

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
    const handle = plugins.platformSdkHost.registerPlugin({
      id: 'grokdebugger',
      // The routes stay owned by grokdebugger and its logs stay under plugins.grokdebugger.
      router: coreSetup.http.createRouter(),
      logger: this.initContext.logger.get(),
      // The artifact bundled with this build. A `url` or `command` placement with a `manifestPath`
      // runs a separately shipped artifact instead, and Kibana reads that manifest.
      bundled: {
        manifestPath: require.resolve('./platform_sdk_manifest.json'),
        load: async () => (await import('./sdk_plugin')).grokdebuggerPlugin,
        entry: require.resolve('./process_entry'),
      },
    });
    // The plugin's state (refused, reconnecting, incompatible...) shows in Kibana's status API.
    coreSetup.status.set(handle.status$);
  }

  start() {}
  stop() {}
}
