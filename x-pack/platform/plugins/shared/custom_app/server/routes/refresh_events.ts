/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { Subject, filter, map, merge, takeUntil } from 'rxjs';
import type { CoreSetup, IRouter, Logger } from '@kbn/core/server';
import { SavedObjectsUtils, defineTopic } from '@kbn/core/server';
import type { WorkflowExecutionDoneData, WorkflowExecutionDoneTopic } from '@kbn/workflows/server';
import type { PackageUpgradedData, PackageUpgradedTopic } from '@kbn/fleet-plugin/server';
import { observableIntoEventSourceStream } from '@kbn/sse-utils-server';
import { CUSTOM_APP_READ_API_PRIVILEGE, REFRESH_EVENTS_API_PATH } from '../../common/constants';

const executionDoneTopic = defineTopic<WorkflowExecutionDoneTopic>('workflows.executionDone');
const packageUpgradedTopic = defineTopic<PackageUpgradedTopic>('fleet.packageUpgraded');

/**
 * Streams, as server-sent events, each workflow execution that ends in the space of the request,
 * and each package Fleet upgraded by itself, so that an app that is shown can ask for its data
 * again. Local to this Kibana node, as the bus is.
 */
export const registerRefreshEventsRoute = (core: CoreSetup, router: IRouter, logger: Logger) => {
  const executionDone$ = new Subject<WorkflowExecutionDoneData>();
  core.pubsub.subscribe(executionDoneTopic, {
    consumer: 'refresh',
    handler: ({ data }) => executionDone$.next(data),
  });
  const packageUpgraded$ = new Subject<PackageUpgradedData>();
  core.pubsub.subscribe(packageUpgradedTopic, {
    consumer: 'packageUpgraded',
    handler: ({ data }) => packageUpgraded$.next(data),
  });

  router.versioned
    .get({
      path: REFRESH_EVENTS_API_PATH,
      access: 'internal',
      // Who may read saved apps may know when the workflows of the space end, and no one else.
      security: { authz: { requiredPrivileges: [CUSTOM_APP_READ_API_PRIVILEGE] } },
    })
    .addVersion({ version: '1', validate: false }, async (context, request, response) => {
      const client = (await context.core).savedObjects.client;
      const spaceId = SavedObjectsUtils.namespaceIdToString(client.getCurrentNamespace());

      // The events never end by themselves: the stream completes when the request goes away, which
      // also clears its keep-alive (an abort signal alone leaves that timer running).
      const events$ = merge(
        executionDone$.pipe(
          filter((event) => event.spaceId === spaceId),
          map(({ executionId, workflowId, status }) => ({
            type: 'workflowExecutionDone',
            executionId,
            workflowId,
            status,
          }))
        ),
        packageUpgraded$.pipe(
          filter((event) => event.spaceId === spaceId),
          map(({ name, version, previousVersion }) => ({
            type: 'packageUpgraded',
            name,
            version,
            previousVersion,
          }))
        )
      ).pipe(takeUntil(request.events.aborted$));
      const body = observableIntoEventSourceStream(events$, {
        signal: new AbortController().signal,
        logger,
      });
      // The headers go out with the first bytes. Without these the request would stay pending in
      // the browser, and its loading indicator on, until the first event or keep-alive.
      body.write(': open\n\n');

      return response.ok({
        headers: {
          'Content-Type': 'text/event-stream',
          'Content-Encoding': 'identity',
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
          'X-Accel-Buffering': 'no',
        },
        body,
      });
    });
};
