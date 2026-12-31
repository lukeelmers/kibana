/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * tasks@1. Implemented on the PoC branch (`kibana-split-poc` 632c41f97152, `src/modules/tasks.ts`);
 * the types below restate it. Operations marked `status: 'specified'` are proposals on top of it.
 *
 * Task Manager stays in Kibana (claiming, capacity, retries, scheduling). A plugin declares task
 * types as data and supplies 1 callback, `run`. Runs get a background scope that carries the task
 * (`scope.task`). A task scheduled with `credentials: 'request'` has an API key that Task Manager
 * keeps; its runs may call Elasticsearch `as: taskUser` (`elasticsearch@1.1`). Dates are ISO
 * strings, as in the implementation.
 */

import type { DurationString, IsoDateString, JsonObject, JsonSchemaObject } from '../types';
import { defineModule } from '../types';

/** `TaskCost` (`task_manager/server/task.ts`): Tiny 1, Normal 2, Large 4, ExtraLarge 10 (`:82-87`). */
export type TaskCostName = 'tiny' | 'normal' | 'large' | 'extraLarge';

/** `TaskPriority`: Maintenance 1, Deferrable 40, Standard 50, UserInteractive 100
 * (`:35-62`). The deprecated aliases Low, NormalLongRunning and Normal map to the same values. */
export type TaskPriorityName = 'maintenance' | 'deferrable' | 'standard' | 'userInteractive';

/** Entry of `manifest.contributes.tasks`. */
export interface TaskTypeDeclaration {
  /** Task type, prefixed with the plugin id: `<pluginId>:<name>`. */
  type: string;
  title: string;
  description?: string;
  /** Run timeout, e.g. `10m`. Task Manager's default is 5m. */
  timeout?: DurationString;
  maxAttempts?: number;
  cost?: TaskCostName;
  priority?: TaskPriorityName;
  /** Proposed (not implemented): `maxConcurrency`, a limit per Kibana instance as today. */
  maxConcurrency?: number;
  /**
   * Proposed (not implemented): JSON Schemas for params and versioned state. Today both are
   * `@kbn/config-schema` objects (`paramsSchema` in 42 files, `stateSchemaByVersion` in 56), and
   * each state version carries an `up(state)` migration function. A JSON Schema cannot carry that
   * function, so state migrations need a `migrateState` callback (1.1 candidate) or stay in a
   * Kibana shell.
   */
  paramsSchema?: JsonSchemaObject;
  stateSchemaByVersion?: { [version: string]: JsonSchemaObject };
}

export interface TasksContributions {
  /** Owned by `tasks`. Extension point `taskManager.TaskDefinition`. */
  tasks: TaskTypeDeclaration[];
}

export interface TaskInstanceData {
  id: string;
  type: string;
  params: JsonObject;
  state: JsonObject;
  attempts: number;
  schedule?: { interval: DurationString };
  runAt?: IsoDateString;
  scheduledAt?: IsoDateString;
  startedAt?: IsoDateString | null;
  retryAt?: IsoDateString | null;
}

/** The callback body minus the scope envelope. */
export interface TaskRunInput {
  task: TaskInstanceData;
}

export interface TaskRunResult {
  state?: JsonObject;
  /** Next run for tasks without a schedule. */
  runAt?: IsoDateString;
}

export interface TasksCallbacks {
  /**
   * Runs 1 task attempt in a background scope.
   *
   * Replaces the `createTaskRunner` of types registered with
   * `plugin.taskManager.setup.registerTaskDefinitions` (35 plugins).
   */
  run(input: TaskRunInput): Promise<TaskRunResult>;
}

/** Typed filter for the proposed `fetch`, replacing raw queries on the task index. */
export interface TaskFetchFilter {
  /** Task types, each 1 of the plugin's own. */
  types: string[];
  status?: Array<'idle' | 'claiming' | 'running' | 'failed' | 'should_delete' | 'unrecognized'>;
  /** Match tasks whose params have these values at these JSON Pointers. */
  params?: Array<{ pointer: string; value: string | number | boolean }>;
  /** Task ids. */
  ids?: string[];
  runAtBefore?: IsoDateString;
  scheduledAt?: { gte?: IsoDateString; lte?: IsoDateString };
  sort?: Array<{ field: 'runAt' | 'scheduledAt'; order: 'asc' | 'desc' }>;
  size?: number;
  searchAfter?: Array<string | number>;
}

export interface TasksHostCalls {
  /**
   * Schedules a task if no task with that id exists. `credentials: 'request'` makes Task Manager
   * create an API key from the end user of this request scope; `regenerateApiKey` replaces it on
   * an existing task.
   *
   * Replaces `plugin.taskManager.start.ensureScheduled` (34 plugins).
   */
  ensureScheduled(params: {
    id: string;
    type: string;
    params?: JsonObject;
    state?: JsonObject;
    schedule?: { interval: DurationString };
    runAt?: IsoDateString;
    scope?: string[];
    credentials?: 'none' | 'request';
    regenerateApiKey?: boolean;
  }): Promise<{
    task: { id: string; type: string; runAt?: IsoDateString; schedule?: { interval: string } };
  }>;
  /** Replaces `plugin.taskManager.start.removeIfExists` (17 plugins). */
  removeIfExists(params: { id: string }): Promise<{ ok: true }>;
  /** Replaces `plugin.taskManager.start.runSoon` (17 plugins). */
  runSoon(params: { id: string }): Promise<{ id: string }>;
  /**
   * Proposed (not implemented): schedules a new task with a generated id.
   *
   * Replaces `plugin.taskManager.start.schedule` (10 plugins).
   */
  schedule(params: {
    type: string;
    params?: JsonObject;
    state?: JsonObject;
    schedule?: { interval: DurationString };
    runAt?: IsoDateString;
  }): Promise<{ task: TaskInstanceData }>;
  /**
   * Proposed (not implemented): reads 1 task of the plugin's own types.
   *
   * Replaces `plugin.taskManager.start.get` (19 plugins).
   */
  get(params: { id: string }): Promise<{ task: TaskInstanceData }>;
  /**
   * Proposed (not implemented): lists tasks of the plugin's own types by a typed filter. Raw
   * queries on the task index are not offered.
   *
   * Replaces `plugin.taskManager.start.fetch` (10 plugins).
   */
  fetch(params: TaskFetchFilter): Promise<{ docs: TaskInstanceData[] }>;
  /**
   * Proposed (not implemented): removes several tasks.
   *
   * Replaces `plugin.taskManager.start.bulkRemove` (9 plugins).
   */
  bulkRemove(params: { ids: string[] }): Promise<{ removed: string[] }>;
}

const t = (summary: string, api: string, plugins: number) => ({
  summary,
  replaces: [{ api, plugins }],
  since: '1.0' as const,
  scope: 'any' as const,
});

const proposed = (summary: string, api: string, plugins: number) => ({
  ...t(summary, api, plugins),
  since: '1.1' as const,
  status: 'specified' as const,
});

export const TASKS_MODULE = defineModule<TasksHostCalls, TasksCallbacks, TasksContributions>({
  name: 'tasks',
  side: 'server',
  version: '1.0',
  status: 'implemented',
  kinds: ['manifest', 'callbacks', 'host_calls'],
  owner: '@elastic/response-ops',
  description: 'Task types as data with a run callback; schedule, run soon and remove tasks.',
  contributions: {
    tasks: {
      summary: 'Task type declarations.',
      replaces: [{ api: 'plugin.taskManager.setup.registerTaskDefinitions', plugins: 35 }],
      since: '1.0',
      extensionPoint: 'taskManager.TaskDefinition',
    },
  },
  callbacks: {
    run: t('Run 1 task attempt.', 'plugin.taskManager.setup.registerTaskDefinitions', 35),
  },
  hostCalls: {
    ensureScheduled: t('Schedule if absent.', 'plugin.taskManager.start.ensureScheduled', 34),
    removeIfExists: t('Remove a task.', 'plugin.taskManager.start.removeIfExists', 17),
    runSoon: t('Run now.', 'plugin.taskManager.start.runSoon', 17),
    schedule: proposed('Schedule a task.', 'plugin.taskManager.start.schedule', 10),
    get: proposed('Read a task.', 'plugin.taskManager.start.get', 19),
    fetch: proposed('List tasks by a typed filter.', 'plugin.taskManager.start.fetch', 10),
    bulkRemove: proposed('Remove several tasks.', 'plugin.taskManager.start.bulkRemove', 9),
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
  notes: [
    'Not modelled in 1.0, each a 1.1 candidate: rrule schedules (alerting, workflows), the run result flags shouldDeleteTask (17 files) and shouldDisableTask, a per-run priority override, runner cancel and cleanup hooks, runAs service accounts, taskTypeGroup, and instance fields userScope, priority, cost and timeoutOverride. Plugins that need them keep a Kibana shell for the task.',
    'About 16 files schedule a task with a request so it runs with an API key. ensureScheduled covers that with credentials: request. The proposed schedule op takes the same option.',
    "fetch today takes raw task-index DSL over `task.*` fields (`task_store.ts:112-118`). The proposed typed filter (task type, id, scheduledAt range, status) is narrower and is scoped by the host to the plugin's own task types. Callers that sort or page need sort and searchAfter, which the filter includes.",
    'Run results cannot request a retry or an unrecoverable failure yet. A failed callback throws in the host task runner (kibana-split-poc platform_sdk_host/server/contributions.ts:200-225), so Task Manager retries it while attempts remain.',
  ],
});
