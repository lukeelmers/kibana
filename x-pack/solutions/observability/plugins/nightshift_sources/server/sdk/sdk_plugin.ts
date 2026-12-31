/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { ReplaySubject } from 'rxjs';
import { definePlugin, type ContractMethod, type Scope } from '@kbn/platform-sdk-node';
import { nightshiftSpaceGate } from '../lib/nightshift_space_gate';
import type { SourcesClient } from '../lib/sources_client';
import {
  reportSourceVolumes,
  SOURCE_VOLUME_TASK_ID,
  SOURCE_VOLUME_TASK_TYPE,
  TASK_INTERVAL,
} from '../lib/telemetry/report_source_volumes';
import { nightshiftSourcesRouteRepository } from '../routes';
import {
  allProjects,
  createScopedSourcesClient,
  createTrackingAnalytics,
  internalSourcesRepository,
  toCoreLogger,
} from './adapters';
import { manifest } from './manifest';
import { routeIdsByEndpoint, toSdkRoutes } from './route_adapter';

const MULTI_SPACE_FLAG = 'nightshift.multiSpace.enabled';

/**
 * The space gate follows the multi space flag, as in the Kibana plugin: read at start, then
 * updated by `featureFlags.changed` events. Until the first value, checks wait (as with the flag$).
 */
const multiSpace$ = new ReplaySubject<boolean>(1);

/** Methods of `SourcesClient` other Kibana plugins call through the contract. */
export const SOURCES_CLIENT_METHODS = [
  'validateQuery',
  'create',
  'update',
  'get',
  'assertReadable',
  'list',
  'delete',
  'setEnabled',
  'getHealth',
] as const satisfies ReadonlyArray<keyof SourcesClient>;

/**
 * nightshiftSources on the platform SDK. The routes, `SourcesClient`, the views client and the
 * volume measurement are the plugin's own code, unchanged; this file only wires them to scopes.
 */
export const nightshiftSourcesPlugin = definePlugin({
  manifest,
  setup(sdk) {
    nightshiftSpaceGate.followMultiSpaceFlag(multiSpace$);
    const isServerless = sdk.host.buildFlavor === 'serverless';

    const sourcesClientMethods = Object.fromEntries(
      SOURCES_CLIENT_METHODS.map((name): [string, ContractMethod] => [
        `sourcesClient.${name}`,
        (args, scope) =>
          (createScopedSourcesClient(scope)[name] as (...a: unknown[]) => Promise<unknown>)(
            ...args
          ),
      ])
    );

    return {
      routes: toSdkRoutes(
        nightshiftSourcesRouteRepository,
        routeIdsByEndpoint(manifest.contributes.routes ?? []),
        (scope) => ({
          // The handlers only read `request.spaceId` (space gate) and pass `request` to
          // `getSourcesClient`, which builds the client from the scope.
          request: { spaceId: scope.space ?? 'default' },
          logger: toCoreLogger(scope.logger),
          getSourcesClient: async () => createScopedSourcesClient(scope),
        })
      ),
      tasks: {
        [SOURCE_VOLUME_TASK_TYPE]: async (task, scope) => {
          if (!scope.task?.hasCredentials) {
            throw new Error('Source volume telemetry task has no user credentials');
          }
          const { analytics, flush } = createTrackingAnalytics(scope);
          // As in the Kibana plugin: routed across linked projects, and metering with Kibana as
          // the primary credential and the task's user as secondary (elasticsearch 1.2).
          await reportSourceVolumes(
            {
              analytics,
              esClient: scope.elasticsearch.withOptions({ projectRouting: allProjects })
                .asTaskUser as any,
              meteringEsClient: scope.elasticsearch.withOptions({
                projectRouting: allProjects,
                secondaryAuth: true,
              }).asTaskUser as any,
              soRepository: internalSourcesRepository(scope),
              isServerless,
              logger: toCoreLogger(scope.logger).get('source-volume-telemetry'),
            },
            scope.signal
          );
          await flush();
          return { state: task.state };
        },
      },
      contract: {
        ...sourcesClientMethods,
        scheduleSourceVolumeTask: async (_args: unknown[], scope: Scope) => {
          await scope.tasks.ensureScheduled({
            id: SOURCE_VOLUME_TASK_ID,
            type: SOURCE_VOLUME_TASK_TYPE,
            schedule: { interval: TASK_INTERVAL },
            params: {},
            state: {},
            scope: ['nightshiftSources'],
            credentials: 'request',
            regenerateApiKey: true,
          });
        },
        removeSourceVolumeTask: async (_args: unknown[], scope: Scope) => {
          await scope.tasks.removeIfExists(SOURCE_VOLUME_TASK_ID);
        },
      },
      onEvent: (event) => {
        if (event.type === 'featureFlags.changed' && event.data.key === MULTI_SPACE_FLAG) {
          multiSpace$.next(event.data.value === true);
        }
      },
    };
  },
  async start(scope) {
    multiSpace$.next(await scope.featureFlags.getValue<boolean>(MULTI_SPACE_FLAG));
  },
});
