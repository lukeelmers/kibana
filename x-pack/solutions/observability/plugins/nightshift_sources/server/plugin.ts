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
import type {
  NightshiftSourcesServerSetup,
  NightshiftSourcesServerStart,
  SourcesClientContract,
} from './types';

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
] as const satisfies ReadonlyArray<keyof SourcesClientContract>;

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
      id: 'nightshiftSources',
      // The routes stay owned by nightshiftSources and its logs stay under its logger.
      router: core.http.createRouter(),
      logger: this.logger,
      // The artifact bundled with this build. A `url` or `command` placement with a `manifestPath`
      // runs a separately shipped artifact instead, and Kibana reads that manifest.
      bundled: {
        manifestPath: require.resolve('./sdk/platform_sdk_manifest.json'),
        load: async () => (await import('./sdk/sdk_plugin')).nightshiftSourcesPlugin,
        entry: require.resolve('./sdk/process_entry'),
      },
      contract: {
        // What this shell forwards; the manifest Kibana loads must declare each, or it is refused.
        methods: [
          ...REMOTE_SOURCES_CLIENT_METHODS.map((name) => `sourcesClient.${name}`),
          'scheduleSourceVolumeTask',
          'removeSourceVolumeTask',
        ],
        events: ['sourceChanged'],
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
    // The plugin's state (refused, reconnecting, incompatible...) shows in Kibana's status API.
    core.status.set(this.sdkPlugin.status$);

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
 * `request`. Arguments and results are JSON; errors keep their HTTP status (Boom), and saved
 * objects errors are core's decorated errors.
 */
function createRemoteSourcesClient(
  sdkPlugin: PlatformSdkPluginHandle,
  request: KibanaRequest
): SourcesClientContract {
  const method =
    (name: (typeof REMOTE_SOURCES_CLIENT_METHODS)[number]) =>
    (...args: unknown[]): Promise<any> =>
      sdkPlugin.invoke(`sourcesClient.${name}`, args, { request });
  return {
    validateQuery: method('validateQuery'),
    create: method('create'),
    update: method('update'),
    get: method('get'),
    assertReadable: method('assertReadable'),
    list: method('list'),
    delete: method('delete'),
    setEnabled: method('setEnabled'),
    getHealth: method('getHealth'),
  };
}
