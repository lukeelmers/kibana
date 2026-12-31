/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type {
  CoreSetup,
  CoreStart,
  KibanaRequest,
  Logger,
  Plugin,
  PluginInitializerContext,
} from '@kbn/core/server';
import type { FeaturesPluginStart } from '@kbn/features-plugin/server';
import { NIGHTSHIFT_FEATURE_ID } from '@kbn/nightshift-shared';
import type {
  PlatformSdkHostSetup,
  PlatformSdkPluginHandle,
} from '@kbn/platform-sdk-host-plugin/server';
import {
  createSourceChangeEmitter,
  type SourceChange,
  type SourceChangeEmitter,
} from './lib/source_change_emitter';
import type { SourcesClient } from './lib/sources_client';
import { manifest } from './sdk/manifest';
import type { NightshiftSourcesServerSetup, NightshiftSourcesServerStart } from './types';

interface SetupDeps {
  platformSdkHost: PlatformSdkHostSetup;
}

interface StartDeps {
  features?: FeaturesPluginStart;
}

/** Kept in sync with `SOURCES_CLIENT_METHODS` in `sdk/sdk_plugin.ts` (checked by a test). */
export const REMOTE_SOURCES_CLIENT_METHODS = [
  'validateQuery',
  'create',
  'update',
  'get',
  'assertReadable',
  'list',
  'delete',
  'setEnabled',
  'getHealth',
] as const;

/**
 * The Kibana side of nightshiftSources. The plugin itself runs on the platform SDK (in process, in
 * a child process or as a service, per `platformSdkHost.placement.nightshiftSources`); this shell
 * registers it and keeps the setup/start contract other plugins use, forwarding calls through the
 * `contract` module. Saved object type, task definition and EBT event type are registered by the
 * host from the manifest.
 */
export class NightshiftSourcesPlugin implements Plugin<
  NightshiftSourcesServerSetup,
  NightshiftSourcesServerStart,
  SetupDeps,
  StartDeps
> {
  private readonly logger: Logger;
  private readonly sourceChangeEmitter: SourceChangeEmitter;
  private sdkPlugin?: PlatformSdkPluginHandle;

  constructor(context: PluginInitializerContext) {
    this.logger = context.logger.get();
    this.sourceChangeEmitter = createSourceChangeEmitter(this.logger.get('source-changes'));
  }

  public setup(core: CoreSetup, plugins: SetupDeps): NightshiftSourcesServerSetup {
    this.sdkPlugin = plugins.platformSdkHost.registerPlugin({
      manifest,
      // The routes stay owned by nightshiftSources and its logs stay under its logger.
      router: core.http.createRouter(),
      logger: this.logger,
      load: async () => (await import('./sdk/sdk_plugin')).nightshiftSourcesPlugin,
      entry: require.resolve('./sdk/process_entry'),
      contract: {
        onEvent: async (event, data, { request }) => {
          if (event !== 'sourceChanged') return;
          if (!request) {
            this.logger.warn('Ignoring a source change emitted outside a request scope');
            return;
          }
          await this.sourceChangeEmitter.emit({ ...(data as SourceChange), request });
        },
      },
    });

    return { onSourceChange: this.sourceChangeEmitter.subscribe };
  }

  public start(core: CoreStart, plugins: StartDeps): NightshiftSourcesServerStart {
    if (plugins.features) {
      const hasFeature = plugins.features
        .getKibanaFeatures()
        .some((f) => f.id === NIGHTSHIFT_FEATURE_ID);
      if (!hasFeature) {
        this.logger.warn(
          `The "${NIGHTSHIFT_FEATURE_ID}" feature is not registered. ` +
            'All nightshiftSources routes will return 403 because their privileges do not exist. ' +
            'Ensure the nightshift plugin is enabled alongside nightshiftSources.'
        );
      }
    }

    const sdkPlugin = this.sdkPlugin!;
    return {
      getSourcesClient: async ({ request }) => createRemoteSourcesClient(sdkPlugin, request),
      scheduleSourceVolumeTask: async (request) => {
        await sdkPlugin.invoke('scheduleSourceVolumeTask', [], { request });
      },
      removeSourceVolumeTask: async () => {
        await sdkPlugin.invoke('removeSourceVolumeTask', []);
      },
    };
  }

  public stop() {}
}

/**
 * A `SourcesClient` for other plugins whose methods run in the SDK plugin, as the user of
 * `request`. Arguments and results are JSON; errors keep their HTTP status (Boom).
 */
function createRemoteSourcesClient(
  sdkPlugin: PlatformSdkPluginHandle,
  request: KibanaRequest
): SourcesClient {
  const client = Object.fromEntries(
    REMOTE_SOURCES_CLIENT_METHODS.map((name) => [
      name,
      (...args: unknown[]) => sdkPlugin.invoke(`sourcesClient.${name}`, args, { request }),
    ])
  );
  // The contract types the client as the class; consumers only call its public methods.
  return client as unknown as SourcesClient;
}
