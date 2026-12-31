/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { PlatformSdkError, type TasksEnsureScheduledRequest } from '@kbn/platform-sdk';
import { defineOperation, type HostCallContext, type HostModule } from './types';

/**
 * tasks@1.0. Task Manager stays in Kibana: task types are registered from the manifest at setup
 * (see `register_contributions.ts`) and their runs call the plugin back (`tasks_v1_run`). These
 * host calls schedule, remove and run tasks, and only for the plugin's own task types: an existing
 * task id of another type is refused.
 */
export const tasksModule: HostModule = {
  name: 'tasks',
  version: '1.0',
  operations: [
    defineOperation({
      operationId: 'tasks_v1_ensureScheduled',
      scope: (body) => (body?.credentials === 'request' ? 'request' : 'any'),
      handler: async (context, body) => {
        const task = validateTask(context, body);
        const taskManager = requireTaskManager(context);
        await checkExistingTask(context, task.id);
        const credentials = task.credentials ?? 'none';
        const scheduled = await taskManager.ensureScheduled(
          {
            id: task.id,
            taskType: task.type,
            params: task.params ?? {},
            state: task.state ?? {},
            ...(task.schedule ? { schedule: { interval: task.schedule.interval } } : {}),
            ...(task.runAt ? { runAt: new Date(task.runAt) } : {}),
            ...(task.scope ? { scope: task.scope } : {}),
          },
          credentials === 'request'
            ? { request: context.scope.request!, regenerateApiKey: task.regenerateApiKey === true }
            : undefined
        );
        return {
          task: {
            id: scheduled.id,
            type: scheduled.taskType,
            ...(scheduled.runAt ? { runAt: new Date(scheduled.runAt).toISOString() } : {}),
            ...(scheduled.schedule?.interval
              ? { schedule: { interval: scheduled.schedule.interval } }
              : {}),
          },
        };
      },
    }),
    defineOperation({
      operationId: 'tasks_v1_removeIfExists',
      scope: 'any',
      handler: async (context, body) => {
        const id = taskId(body?.id);
        await checkExistingTask(context, id);
        await requireTaskManager(context).removeIfExists(id);
        return { ok: true as const };
      },
    }),
    defineOperation({
      operationId: 'tasks_v1_runSoon',
      scope: 'any',
      handler: async (context, body) => {
        const id = taskId(body?.id);
        const exists = await checkExistingTask(context, id);
        if (!exists) throw new PlatformSdkError('not_found', `task "${id}" does not exist`);
        await requireTaskManager(context).runSoon(id);
        return { id };
      },
    }),
  ],
};

function requireTaskManager({ services }: HostCallContext) {
  const taskManager = services.getTaskManager();
  if (!taskManager) {
    throw new PlatformSdkError('not_available', 'Task Manager is not available in this Kibana');
  }
  return taskManager;
}

function ownTaskTypes({ plugin }: HostCallContext) {
  return (plugin.manifest.contributes.tasks ?? []).map((task) => task.type);
}

/** Refuses ids of tasks that exist with a type the plugin did not declare. Returns whether it exists. */
async function checkExistingTask(context: HostCallContext, id: string) {
  let existing;
  try {
    existing = await requireTaskManager(context).get(id);
  } catch (error) {
    if (error?.output?.statusCode === 404 || error?.statusCode === 404) return false;
    throw error;
  }
  if (!ownTaskTypes(context).includes(existing.taskType)) {
    throw new PlatformSdkError(
      'forbidden',
      `task "${id}" is not a task of plugin "${context.plugin.id}"`
    );
  }
  return true;
}

function taskId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new PlatformSdkError('bad_request', '"id" must be a non-empty string');
  }
  return value;
}

function validateTask(
  context: HostCallContext,
  body: TasksEnsureScheduledRequest
): TasksEnsureScheduledRequest {
  const fail = (message: string): never => {
    throw new PlatformSdkError('bad_request', message);
  };
  taskId(body?.id);
  if (!ownTaskTypes(context).includes(body.type)) {
    throw new PlatformSdkError(
      'forbidden',
      `"${body.type}" is not a task type of plugin "${context.plugin.id}"`
    );
  }
  for (const key of ['params', 'state'] as const) {
    const value = body[key];
    if (
      value !== undefined &&
      (typeof value !== 'object' || value === null || Array.isArray(value))
    ) {
      fail(`"${key}" must be an object`);
    }
  }
  if (body.schedule !== undefined && typeof body.schedule?.interval !== 'string') {
    fail('"schedule.interval" must be a string');
  }
  if (body.runAt !== undefined && Number.isNaN(Date.parse(body.runAt))) {
    fail('"runAt" must be a date-time');
  }
  if (
    body.scope !== undefined &&
    !(Array.isArray(body.scope) && body.scope.every((s) => typeof s === 'string'))
  ) {
    fail('"scope" must be an array of strings');
  }
  if (
    body.credentials !== undefined &&
    body.credentials !== 'none' &&
    body.credentials !== 'request'
  ) {
    fail('"credentials" must be "none" or "request"');
  }
  return body;
}
