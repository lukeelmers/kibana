/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { KibanaRequest } from '@kbn/core/server';
import {
  TaskCost,
  TaskPriority,
  type TaskManagerSetupContract,
  type TaskManagerStartContract,
} from '@kbn/task-manager-plugin/server';
import {
  reportSourceVolumes,
  SOURCE_VOLUME_TASK_ID,
  SOURCE_VOLUME_TASK_TYPE,
  TASK_INTERVAL,
  TASK_TIMEOUT,
  type SourceVolumeTaskDeps,
} from './report_source_volumes';

export {
  reportSourceVolumes,
  SOURCE_VOLUME_TASK_ID,
  SOURCE_VOLUME_TASK_TYPE,
  type SourceVolumeTaskDeps,
} from './report_source_volumes';

export const registerSourceVolumeTask = ({
  taskManager,
  getDeps,
}: {
  taskManager: TaskManagerSetupContract;
  getDeps: (request: KibanaRequest) => Promise<SourceVolumeTaskDeps>;
}): void => {
  taskManager.registerTaskDefinitions({
    [SOURCE_VOLUME_TASK_TYPE]: {
      title: 'Nightshift Sources - daily volume telemetry',
      description:
        'Reports the data volume each configured nightshift source matched over the past 24 hours via EBT.',
      timeout: TASK_TIMEOUT,
      maxAttempts: 1,
      cost: TaskCost.Normal,
      priority: TaskPriority.Maintenance,
      createTaskRunner: ({ taskInstance, fakeRequest, signal }) => ({
        async run() {
          if (!fakeRequest) {
            throw new Error('Source volume telemetry task has no user credentials');
          }
          await reportSourceVolumes(await getDeps(fakeRequest), signal);
          return { state: taskInstance.state };
        },
      }),
    },
  });
};

export const scheduleSourceVolumeTask = async (
  taskManager: TaskManagerStartContract,
  request: KibanaRequest
): Promise<void> => {
  const task = {
    id: SOURCE_VOLUME_TASK_ID,
    taskType: SOURCE_VOLUME_TASK_TYPE,
    schedule: { interval: TASK_INTERVAL },
    params: {},
    state: {},
    scope: ['nightshiftSources'],
  };
  await taskManager.ensureScheduled(task, { request, regenerateApiKey: true });
};

/** Removing the task also invalidates the API key it was scheduled with. */
export const removeSourceVolumeTask = async (
  taskManager: TaskManagerStartContract
): Promise<void> => {
  await taskManager.removeIfExists(SOURCE_VOLUME_TASK_ID);
};
