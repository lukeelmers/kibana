/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import {
  PlatformSdkError,
  isInNamespace,
  namespacePrefixOf,
  type TasksEnsureScheduledRequest,
} from '@kbn/platform-sdk';
import { defineOperation, type HostCallContext, type HostModule } from './types';

export const USER_CREDENTIALS_PERMISSION = 'tasks.userCredentials';

/**
 * tasks@1.0. Task Manager stays in Kibana: task types are registered from the manifest at setup
 * (see `contributions.ts`) and their runs call the plugin back (`tasks_v1_run`). These host calls
 * schedule, remove and run tasks:
 * - only tasks of the plugin's own task types: an existing task of another type is `403 forbidden`;
 * - task ids live in the plugin's namespace (`ownedTaskId`), so no plugin can claim or block the
 *   ids of another plugin or of Kibana;
 * - `credentials: "request"` (Task Manager creates an API key for the end user, used by later runs
 *   as `taskUser`) needs the `tasks.userCredentials` permission.
 */
export const tasksModule: HostModule = {
  name: 'tasks',
  operations: [
    defineOperation({
      operationId: 'tasks_v1_ensureScheduled',
      scope: (body) => (body?.credentials === 'request' ? 'request' : 'any'),
      permission: (body) =>
        body?.credentials === 'request' ? USER_CREDENTIALS_PERMISSION : undefined,
      handler: async (context, body) => {
        const task = validateTask(context, body);
        const taskManager = requireTaskManager(context);
        const id = ownedTaskId(context, task.id);
        await checkExistingTask(context, id);
        const credentials = task.credentials ?? 'none';
        if (credentials === 'request') {
          // The key outlives the user's session and keeps the user's privileges until the task is
          // removed or the key is invalidated, so it is logged.
          context.plugin.audit?.(
            `scheduled task "${id}" (${task.type}) with an API key for the end user of the request`
          );
        }
        const scheduled = await taskManager.ensureScheduled(
          {
            id,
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
        const id = ownedTaskId(context, taskId(body?.id));
        await checkExistingTask(context, id);
        await requireTaskManager(context).removeIfExists(id);
        return { ok: true as const };
      },
    }),
    defineOperation({
      operationId: 'tasks_v1_runSoon',
      scope: 'any',
      handler: async (context, body) => {
        const id = ownedTaskId(context, taskId(body?.id));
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

/**
 * The Task Manager id for an id the plugin gave. An id in the plugin's namespace (see
 * `namespacePrefixes`) is used as is, unless a registered SDK plugin with a longer id owns it
 * (`foo-bar:x` belongs to `fooBar`, not `foo`). Any other id is stored as `<pluginId>:<id>`.
 * The result is always in the plugin's namespace and maps to itself, so a plugin can pass the
 * returned id back. Existing ids of the ported plugins are already in their namespaces.
 */
export function ownedTaskId(
  { plugin, services }: Pick<HostCallContext, 'plugin' | 'services'>,
  id: string
): string {
  const owner = taskIdOwner(id, services.sdkPluginIds?.() ?? [plugin.id]);
  return owner === plugin.id ? id : `${plugin.id}:${id}`;
}

/** The SDK plugin whose namespace `id` is in (longest matching prefix wins), if any. */
function taskIdOwner(id: string, pluginIds: readonly string[]) {
  let owner: string | undefined;
  let longest = -1;
  for (const pluginId of pluginIds) {
    if (!isInNamespace(pluginId, id)) continue;
    const length = namespacePrefixOf(pluginId, id)!.length;
    if (length > longest) {
      owner = pluginId;
      longest = length;
    }
  }
  return owner;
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
