/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * tasks@1. Being implemented on the PoC branch by another stream; brief proposal.
 *
 * Task Manager stays in Kibana (claiming, capacity, retries, scheduling). A plugin declares task
 * types as data and supplies 1 callback, `run`. A task without an API key runs in a background
 * scope; a task scheduled with a user's API key (`userScope`) runs in a request scope of that key.
 * The same execution contract as rule executors applies: deadline = the type's `timeout`, abort
 * on cancel, state in and out as JSON.
 */

import type {
  DurationString,
  EpochMillis,
  IsoDateString,
  JsonObject,
  JsonSchemaObject,
} from '../types';
import { defineModule } from '../types';

export interface TaskTypeDeclaration {
  type: string;
  title?: string;
  timeout?: DurationString;
  maxAttempts?: number;
  /** Concurrency cap across Kibana nodes (`maxConcurrency`). */
  maxConcurrency?: number;
  cost?: 'tiny' | 'normal' | 'extralarge';
  priority?: 'normal' | 'low';
  paramsSchema?: JsonSchemaObject;
  stateSchemaByVersion?: Record<string, JsonSchemaObject>;
}

export interface TasksContributions {
  /** Owned by `tasks`. Extension point `taskManager.TaskDefinition`. */
  tasks: TaskTypeDeclaration[];
}

export interface TaskRunInput {
  taskType: string;
  taskId: string;
  params: JsonObject;
  state: JsonObject;
  attempts: number;
  scheduledAt: EpochMillis;
  startedAt: EpochMillis;
}

export interface TaskRunResult {
  state: JsonObject;
  /** Override the next run (`runAt`) or schedule. */
  runAt?: EpochMillis;
  schedule?: { interval: DurationString };
  /** Ask Task Manager to retry, with optional delay. */
  retry?: boolean | EpochMillis;
  /** Mark the task as permanently failed (`throwUnrecoverableError`). */
  unrecoverable?: boolean;
}

export interface TasksCallbacks {
  /**
   * Runs 1 task attempt.
   *
   * Replaces the `createTaskRunner` of types registered with
   * `plugin.taskManager.setup.registerTaskDefinitions` (35 plugins).
   */
  run(input: TaskRunInput): Promise<TaskRunResult>;
}

export interface TaskInstanceWire {
  id: string;
  taskType: string;
  params: JsonObject;
  state: JsonObject;
  schedule?: { interval: DurationString };
  runAt?: IsoDateString;
  enabled?: boolean;
  status?: string;
}

export interface TasksHostCalls {
  /**
   * Schedules a task if no task with that id exists.
   *
   * Replaces `plugin.taskManager.start.ensureScheduled` (34 plugins).
   */
  ensureScheduled(params: { task: TaskInstanceWire }): Promise<{ task: TaskInstanceWire }>;
  /**
   * Schedules a new task.
   *
   * Replaces `plugin.taskManager.start.schedule` (10 plugins).
   */
  schedule(params: { task: TaskInstanceWire }): Promise<{ task: TaskInstanceWire }>;
  /**
   * Reads 1 task.
   *
   * Replaces `plugin.taskManager.start.get` (19 plugins).
   */
  get(params: { id: string }): Promise<{ task: TaskInstanceWire }>;
  /**
   * Removes a task if it exists.
   *
   * Replaces `plugin.taskManager.start.removeIfExists` (17 plugins).
   */
  removeIfExists(params: { id: string }): Promise<void>;
  /**
   * Runs a task as soon as possible.
   *
   * Replaces `plugin.taskManager.start.runSoon` (17 plugins).
   */
  runSoon(params: { id: string }): Promise<void>;
  /**
   * Searches tasks of the plugin's own types.
   *
   * Replaces `plugin.taskManager.start.fetch` (10 plugins).
   */
  fetch(params: { query: JsonObject; size?: number }): Promise<{ docs: TaskInstanceWire[] }>;
  /**
   * Removes several tasks.
   *
   * Replaces `plugin.taskManager.start.bulkRemove` (9 plugins).
   */
  bulkRemove(params: { ids: string[] }): Promise<void>;
}

const t = (summary: string, api: string, plugins: number) => ({
  summary,
  replaces: [{ api, plugins }],
  since: '1.0' as const,
  scope: 'any' as const,
});

export const TASKS_MODULE = defineModule<TasksHostCalls, TasksCallbacks, TasksContributions>({
  name: 'tasks',
  side: 'server',
  version: '1.0',
  status: 'being_implemented',
  kinds: ['manifest', 'callbacks', 'host_calls'],
  owner: '@elastic/response-ops',
  description: 'Task types as data with a run callback; schedule, run and remove tasks.',
  contributions: {
    tasks: {
      summary: 'Task type declarations.',
      replaces: [{ api: 'plugin.taskManager.setup.registerTaskDefinitions', plugins: 35 }],
      since: '1.0',
      extensionPoint: 'taskManager.TaskDefinition',
    },
  },
  callbacks: {
    run: { ...t('Run 1 task attempt.', 'plugin.taskManager.setup.registerTaskDefinitions', 35) },
  },
  hostCalls: {
    ensureScheduled: t('Schedule if absent.', 'plugin.taskManager.start.ensureScheduled', 34),
    schedule: t('Schedule a task.', 'plugin.taskManager.start.schedule', 10),
    get: t('Read a task.', 'plugin.taskManager.start.get', 19),
    removeIfExists: t('Remove a task.', 'plugin.taskManager.start.removeIfExists', 17),
    runSoon: t('Run now.', 'plugin.taskManager.start.runSoon', 17),
    fetch: t('Search tasks.', 'plugin.taskManager.start.fetch', 10),
    bulkRemove: t('Remove several tasks.', 'plugin.taskManager.start.bulkRemove', 9),
  },
  permissions: [],
  omitted: [
    { api: 'plugin.taskManager.start.bulkUpdateState', plugins: 7, reason: '1.1 candidate.' },
    { api: 'plugin.taskManager.start.bulkUpdateSchedules', plugins: 7, reason: '1.1 candidate.' },
    { api: 'plugin.taskManager.start.bulkEnable', plugins: 5, reason: '1.1 candidate.' },
    { api: 'plugin.taskManager.start.bulkDisable', plugins: 5, reason: '1.1 candidate.' },
    { api: 'plugin.taskManager.start.bulkGet', plugins: 5, reason: '1.1 candidate.' },
    { api: 'plugin.taskManager.start.bulkSchedule', plugins: 4, reason: '1.1 candidate.' },
  ],
});
