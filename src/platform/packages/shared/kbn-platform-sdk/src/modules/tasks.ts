/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { CallbackEnvelope } from '../protocol';

/**
 * tasks@1
 *
 * Task Manager stays in Kibana. The plugin declares its task types as data in
 * `manifest.contributes.tasks`; the host registers a task definition for each at setup. When Task
 * Manager runs a task, the host opens a background scope for the run and calls `tasks_v1_run` on the
 * plugin with the task instance as plain data. The plugin answers with the new state (and optionally
 * when to run next); Task Manager persists it. Retries, claiming, timeouts and scheduling semantics
 * are Task Manager's, unchanged.
 *
 * - Cancellation: when Task Manager cancels the run (timeout, shutdown), the host closes the scope.
 *   The plugin's in-flight host calls fail with `aborted` / `scope_closed` and the HTTP call to the
 *   plugin is closed, so the plugin sees its scope signal abort.
 * - Credentials: a task scheduled with `credentials: "request"` keeps an API key in Task Manager. Its
 *   runs get a background scope with `task.hasCredentials: true`, in which
 *   `elasticsearch_v1_request` accepts `as: taskUser`. The scope still has no user (`principal` null).
 * - Ownership: a plugin can only schedule, run or remove tasks of the types it declared.
 */

export type TaskCostName = 'tiny' | 'normal' | 'large' | 'extraLarge';

export type TaskPriorityName = 'maintenance' | 'deferrable' | 'standard' | 'userInteractive';

/** Entry of `manifest.contributes.tasks`. Owned by `tasks`. */
export interface TaskTypeDeclaration {
  /** Task type, prefixed with the plugin id: `<pluginId>:<name>`. */
  type: string;
  title: string;
  description?: string;
  /** Run timeout, e.g. `10m` (`<n>s`, `<n>m` or `<n>h`). Task Manager's default is 5m. */
  timeout?: string;
  /** Attempts before Task Manager gives up on a failed run. */
  maxAttempts?: number;
  cost?: TaskCostName;
  priority?: TaskPriorityName;
  /**
   * Version of the state the plugin reads and writes (integer from 1). Kibana stores it with the
   * state (Task Manager's `stateVersion`), sends the stored one in each run, and refuses to run
   * state stored at a higher version than declared (a rollback). Older state is the handler's to
   * migrate.
   */
  stateSchemaVersion?: number;
}

/** The task instance as the plugin sees it in `tasks_v1_run`. Dates are ISO strings. */
export interface TaskInstanceData {
  id: string;
  type: string;
  params: Record<string, unknown>;
  state: Record<string, unknown>;
  attempts: number;
  schedule?: { interval: string };
  runAt?: string;
  scheduledAt?: string;
  startedAt?: string | null;
  retryAt?: string | null;
  /**
   * The version `state` was written at, when the task type declares `stateSchemaVersion` and the
   * state was written since. Absent: unversioned state (written before the type declared one).
   */
  stateSchemaVersion?: number;
}

/** Body of `POST /v1/tasks@1/run` (host calls plugin). The envelope carries a background scope. */
export interface TasksRunRequest extends CallbackEnvelope {
  task: TaskInstanceData;
}

/** What the plugin returns from a run. Omitted `state` keeps the current state. */
export interface TasksRunResponse {
  state?: Record<string, unknown>;
  /**
   * The version the returned state is written at. Optional; when given it must equal the task
   * type's declared `stateSchemaVersion` (Kibana stores state at the declared version only).
   */
  stateSchemaVersion?: number;
  /** ISO time of the next run, for tasks without a schedule. */
  runAt?: string;
}

/** Body of `POST /v1/tasks@1/ensureScheduled`. */
export interface TasksEnsureScheduledRequest {
  id: string;
  type: string;
  params?: Record<string, unknown>;
  state?: Record<string, unknown>;
  schedule?: { interval: string };
  runAt?: string;
  /** Task Manager `scope`, e.g. `["myPlugin"]`. */
  scope?: string[];
  /**
   * `request`: Task Manager creates an API key from the end user of this request scope (needs a
   * request scope); runs then get `as: taskUser`. `none` (default): no credentials.
   */
  credentials?: 'none' | 'request';
  /** With `credentials: request`, replace the API key of an existing task. */
  regenerateApiKey?: boolean;
}

export interface TasksEnsureScheduledResponse {
  task: { id: string; type: string; runAt?: string; schedule?: { interval: string } };
}

/** Body of `POST /v1/tasks@1/removeIfExists` and `POST /v1/tasks@1/runSoon`. */
export interface TasksByIdRequest {
  id: string;
}

export interface TasksRemoveIfExistsResponse {
  ok: true;
}

export interface TasksRunSoonResponse {
  id: string;
}

/** Scope data for a background scope opened for a task run. */
export interface TaskScopeData {
  id: string;
  type: string;
  /** Task Manager holds an API key for this task: `as: taskUser` works in this scope. */
  hasCredentials: boolean;
}
