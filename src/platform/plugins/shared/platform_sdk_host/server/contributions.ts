/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { schema, type Type } from '@kbn/config-schema';
import type { CoreSetup, SavedObjectsType } from '@kbn/core/server';
import type {
  SavedObjectsModelChange,
  SavedObjectsModelVersionMap,
} from '@kbn/core-saved-objects-server';
import type { Logger } from '@kbn/logging';
import {
  PlatformSdkError,
  type SavedObjectAttributeSchema,
  type SavedObjectTypeDeclaration,
  type TaskInstanceData,
  type TaskTypeDeclaration,
} from '@kbn/platform-sdk';
import {
  TaskCost,
  TaskErrorSource,
  TaskPriority,
  createTaskRunError,
  type ConcreteTaskInstance,
  type TaskManagerSetupContract,
} from '@kbn/task-manager-plugin/server';
import type { CallbackFactory, OpenCallback } from './callbacks';
import type { RegisteredPlugin } from './registered_plugin';
import { opaqueStateSchemas } from './task_state_schemas';

/** Task Manager's default timeout, used when a task type does not declare one. */
const DEFAULT_TASK_TIMEOUT = '5m';
/** Largest task `state` a run may return (it is written to the task document). */
export const MAX_TASK_STATE_BYTES = 1024 * 1024;

const TASK_COST: Record<NonNullable<TaskTypeDeclaration['cost']>, TaskCost> = {
  tiny: TaskCost.Tiny,
  normal: TaskCost.Normal,
  large: TaskCost.Large,
  extraLarge: TaskCost.ExtraLarge,
};

const TASK_PRIORITY: Record<NonNullable<TaskTypeDeclaration['priority']>, TaskPriority> = {
  maintenance: TaskPriority.Maintenance,
  deferrable: TaskPriority.Deferrable,
  standard: TaskPriority.Standard,
  userInteractive: TaskPriority.UserInteractive,
};

export interface ContributionDeps {
  core: Pick<CoreSetup, 'savedObjects' | 'analytics'>;
  taskManager?: TaskManagerSetupContract;
  callbacks: CallbackFactory;
  /** How long a task run waits for the plugin's first start. */
  readyTimeoutMs: number;
  /** Upper bound of a task run (`maxScopeLifetime`): the Task Manager timeout is capped to it. */
  maxScopeLifetimeMs: number;
  /** When the plugin is unavailable before a run was delivered, the run is retried this much later. */
  unavailableRetryDelayMs: number;
  /** When the plugin is refused (incompatible, disabled), the run is retried this much later. */
  incompatibleRetryDelayMs?: number;
  /**
   * Delay for a plugin whose process was refused at connect (it serves another manifest): the
   * backend retries the connection at this interval, so tasks follow it and recover with the routes.
   */
  connectRefusalRetryDelayMs?: number;
  logger: Logger;
}

/**
 * Registers what the manifest declares as data, at Kibana setup, before any plugin process runs:
 * saved object types (so migrations never wait for a child), Task Manager definitions whose runner
 * calls the plugin back, and EBT event types.
 *
 * Core, Task Manager and the analytics client throw on a duplicate name. Admission checks names
 * first, but a Kibana plugin may hold the same name: each registration is guarded, and a failure is
 * returned (the caller disables the plugin) instead of stopping Kibana. What registered before the
 * failure stays registered; core has no unregister.
 */
export function registerContributions(plugin: RegisteredPlugin, deps: ContributionDeps): string[] {
  const { contributes } = plugin.manifest;
  const problems: string[] = [];
  const guard = (what: string, register: () => void) => {
    try {
      register();
    } catch (error) {
      problems.push(`cannot register ${what}: ${error.message}`);
    }
  };
  for (const type of contributes.savedObjectTypes ?? []) {
    // Driven by a static manifest, registered at setup for every placement and even when the
    // plugin cannot run, so the set of types does not depend on runtime state.
    guard(`saved object type "${type.name}"`, () =>
      // eslint-disable-next-line @kbn/eslint/no_conditional_saved_object_type_registration
      deps.core.savedObjects.registerType(toSavedObjectsType(type))
    );
  }
  for (const event of contributes.telemetryEvents ?? []) {
    guard(`telemetry event type "${event.eventType}"`, () =>
      deps.core.analytics.registerEventType({
        eventType: event.eventType,
        schema: event.schema as any,
      })
    );
  }
  const tasks = contributes.tasks ?? [];
  if (tasks.length > 0) {
    if (!deps.taskManager) {
      deps.logger.error(
        `SDK plugin "${plugin.id}" declares task types but Task Manager is not available; they are not registered`
      );
      return problems;
    }
    // 1 log gate per plugin: runs that cannot reach it log once per state, not once per run.
    const gate = new TaskLogGate(deps.logger);
    for (const task of tasks) {
      guard(`task type "${task.type}"`, () =>
        deps.taskManager!.registerTaskDefinitions({
          [task.type]: taskDefinition(plugin, task, deps, gate),
        })
      );
    }
  }
  return problems;
}

/** The saved object type core registers for a declaration. Only declarative parts exist. */
export function toSavedObjectsType(declaration: SavedObjectTypeDeclaration): SavedObjectsType {
  const modelVersions: SavedObjectsModelVersionMap = {};
  for (const [version, modelVersion] of Object.entries(declaration.modelVersions ?? {})) {
    const attributes = modelVersion.schemas?.attributes;
    const create = attributes
      ? (toConfigSchema(attributes) as ReturnType<typeof schema.object>)
      : undefined;
    modelVersions[version as keyof SavedObjectsModelVersionMap] = {
      changes: modelVersion.changes as SavedObjectsModelChange[],
      ...(create
        ? {
            schemas: {
              create,
              forwardCompatibility: create.extends({}, { unknowns: 'ignore' }),
            },
          }
        : {}),
    };
  }
  return {
    name: declaration.name,
    hidden: declaration.hidden ?? false,
    namespaceType: declaration.namespaceType,
    mappings: declaration.mappings as SavedObjectsType['mappings'],
    ...(declaration.management
      ? {
          management: {
            ...(declaration.management.importableAndExportable !== undefined
              ? { importableAndExportable: declaration.management.importableAndExportable }
              : {}),
          },
        }
      : {}),
    modelVersions,
  };
}

/** Turns the manifest's attribute schema subset into `@kbn/config-schema`, rule for rule. */
export function toConfigSchema(json: SavedObjectAttributeSchema): Type<any> {
  switch (json.type) {
    case 'string':
      if (json.enum) {
        const literals = json.enum.map((value) => schema.literal(value));
        return literals.length === 1 ? literals[0] : schema.oneOf(literals as [Type<string>]);
      }
      return schema.string({
        ...(json.minLength !== undefined ? { minLength: json.minLength } : {}),
        ...(json.maxLength !== undefined ? { maxLength: json.maxLength } : {}),
      });
    case 'boolean':
      return schema.boolean();
    case 'integer':
    case 'number':
      return schema.number({
        ...(json.minimum !== undefined ? { min: json.minimum } : {}),
        ...(json.maximum !== undefined ? { max: json.maximum } : {}),
        ...(json.type === 'integer'
          ? {
              validate: (value: number) =>
                Number.isInteger(value) ? undefined : 'must be an integer',
            }
          : {}),
      });
    case 'array':
      return schema.arrayOf(toConfigSchema(json.items), {
        ...(json.minItems !== undefined ? { minSize: json.minItems } : {}),
        ...(json.maxItems !== undefined ? { maxSize: json.maxItems } : {}),
      });
    case 'object': {
      const required = json.required ?? [];
      return schema.object(
        Object.fromEntries(
          Object.entries(json.properties).map(([key, property]) => {
            const type = toConfigSchema(property);
            return [key, required.includes(key) ? type : schema.maybe(type)];
          })
        )
      );
    }
  }
}

/**
 * A Task Manager definition whose runner calls the plugin in a background task scope.
 *
 * Retry policy:
 * - The plugin is not ready (first start still under way, or lost and reconnecting), or the run
 *   request was never delivered: the run reports success with a `taskRunError` and the unchanged
 *   state, and runs again after `unavailableRetryDelayMs` (or at the next scheduled run, if
 *   sooner). No attempt is used, so a plugin restart does not lose a one-off task or a day of a
 *   daily task.
 * - The run was delivered and failed (handler error, timeout, connection lost mid-run): a normal
 *   failed attempt. Task Manager retries up to `maxAttempts`, and a recurring task keeps its
 *   schedule. Runs are therefore at least once: a run cut off after its side effects runs again.
 * The Task Manager timeout is the declared one capped at `maxScopeLifetime`, the scope's limit.
 */
function taskDefinition(
  plugin: RegisteredPlugin,
  task: TaskTypeDeclaration,
  deps: ContributionDeps,
  gate: TaskLogGate = new TaskLogGate(deps.logger)
) {
  const declared = task.timeout ?? DEFAULT_TASK_TIMEOUT;
  const timeout =
    durationMs(declared) > deps.maxScopeLifetimeMs
      ? `${Math.floor(deps.maxScopeLifetimeMs / 1000)}s`
      : declared;
  if (timeout !== declared) {
    deps.logger.warn(
      `SDK plugin "${plugin.id}" task type "${task.type}" declares timeout ${declared}; ` +
        `using ${timeout} (platformSdkHost.maxScopeLifetime)`
    );
  }
  /**
   * Reschedules the run without using an attempt and without touching the stored task: the state
   * and its `stateVersion` are written back as they were (`shouldValidate: false`; with validation,
   * Task Manager would stamp the state with this release's declared version).
   * - `unavailable`: the process is starting or reconnecting (`unavailableRetryDelayMs`);
   * - `connect_refused`: the process serves another manifest; the backend keeps retrying at
   *   `connectRefusalRetryDelayMs`, so tasks recover within that of the routes;
   * - `incompatible`: refused at start or state too new; only a restart or another release changes
   *   it (`incompatibleRetryDelayMs`).
   */
  const retryLater = (
    taskInstance: ConcreteTaskInstance,
    reason: string,
    kind: 'unavailable' | 'connect_refused' | 'incompatible' = 'unavailable'
  ) => {
    const delay =
      kind === 'incompatible'
        ? (deps.incompatibleRetryDelayMs ?? deps.unavailableRetryDelayMs)
        : kind === 'connect_refused'
          ? (deps.connectRefusalRetryDelayMs ?? deps.unavailableRetryDelayMs)
          : deps.unavailableRetryDelayMs;
    const retryAt = Date.now() + delay;
    const interval = taskInstance.schedule?.interval;
    const nextScheduled =
      interval && /^[1-9][0-9]*[smh]$/.test(interval)
        ? Date.now() + durationMs(interval)
        : undefined;
    const label = kind === 'unavailable' ? 'unavailable' : 'incompatible';
    gate.log(
      `${kind}: ${reason}`,
      `SDK plugin "${plugin.id}" is ${label} for its tasks (${reason}); runs are rescheduled ` +
        `every ${Math.round(delay / 1000)}s (or at their next scheduled run) without using an ` +
        `attempt. Logged once until this changes.`
    );
    return {
      state: taskInstance.state,
      shouldValidate: false,
      taskRunError: createTaskRunError(
        new Error(`plugin "${plugin.id}" is unavailable: ${reason}`),
        TaskErrorSource.FRAMEWORK
      ),
      ...(nextScheduled !== undefined && nextScheduled <= retryAt
        ? {}
        : { runAt: new Date(retryAt) }),
    };
  };
  return {
    title: task.title,
    ...(task.description ? { description: task.description } : {}),
    timeout,
    // Task Manager stores the version with the state (`stateVersion`). The schema accepts any
    // object: the plugin owns its state's shape and migrates older versions itself.
    ...(task.stateSchemaVersion !== undefined
      ? { stateSchemaByVersion: opaqueStateSchemas(task.stateSchemaVersion) }
      : {}),
    ...(task.maxAttempts !== undefined ? { maxAttempts: task.maxAttempts } : {}),
    ...(task.cost ? { cost: TASK_COST[task.cost] } : {}),
    ...(task.priority ? { priority: TASK_PRIORITY[task.priority] } : {}),
    createTaskRunner: ({
      taskInstance,
      fakeRequest,
      signal,
    }: {
      taskInstance: ConcreteTaskInstance;
      fakeRequest?: Parameters<CallbackFactory['openTask']>[2];
      signal?: AbortSignal;
    }) => {
      let callback: OpenCallback | undefined;
      return {
        run: async () => {
          const problem = plugin.problem;
          if (problem) {
            // Refused at start: nothing changes until Kibana restarts with another manifest.
            return retryLater(taskInstance, problem.message, 'incompatible');
          }
          const backend = plugin.backend;
          if (!backend) {
            return retryLater(taskInstance, 'not started');
          }
          try {
            await backend.whenReady(deps.readyTimeoutMs);
          } catch (error) {
            const incompatible = error instanceof PlatformSdkError && error.code === 'incompatible';
            return retryLater(
              taskInstance,
              error.message,
              incompatible ? 'connect_refused' : 'unavailable'
            );
          }
          const declaredVersion = task.stateSchemaVersion;
          const storedVersion = taskInstance.stateVersion;
          if (storedVersion !== undefined && storedVersion > (declaredVersion ?? 0)) {
            // A rollback: this release would read state it does not understand and overwrite it.
            // The state is kept and the run waits for a release that declares that version.
            return retryLater(
              taskInstance,
              `task type "${task.type}" state is at schema version ${storedVersion}, written by ` +
                `a newer release; this release declares ${declaredVersion ?? 'none'}`,
              'incompatible'
            );
          }
          gate.clear();
          callback = await deps.callbacks.openTask(
            plugin,
            { id: taskInstance.id, type: taskInstance.taskType, hasCredentials: !!fakeRequest },
            fakeRequest,
            durationMs(timeout)
          );
          // Task Manager cancels on timeout: the scope closes, the callback and host calls abort.
          const onAbort = () => callback?.close();
          signal?.addEventListener('abort', onAbort, { once: true });
          try {
            let result;
            try {
              result = await backend.call(
                'tasks_v1_run',
                {
                  ...callback.envelope,
                  task: {
                    ...toTaskData(taskInstance),
                    ...(storedVersion !== undefined ? { stateSchemaVersion: storedVersion } : {}),
                  },
                },
                { timeoutMs: callback.timeoutMs, ...(signal ? { signal } : {}) }
              );
            } catch (error) {
              if (
                error instanceof PlatformSdkError &&
                error.code === 'unavailable' &&
                error.details?.delivered === false
              ) {
                return retryLater(taskInstance, error.message);
              }
              throw error;
            }
            // A declared version must come back: without it Task Manager would stamp the declared
            // version on state the plugin may not have migrated.
            if (
              (result?.stateSchemaVersion !== undefined || declaredVersion !== undefined) &&
              result?.stateSchemaVersion !== declaredVersion
            ) {
              throw new PlatformSdkError(
                'internal_error',
                `the run returned state at schema version ${result?.stateSchemaVersion ?? 'none'}; ` +
                  `task type "${task.type}" declares ${declaredVersion ?? 'none'}`
              );
            }
            const state = result?.state ?? taskInstance.state;
            const stateBytes = Buffer.byteLength(JSON.stringify(state));
            if (stateBytes > MAX_TASK_STATE_BYTES) {
              throw new PlatformSdkError(
                'internal_error',
                `task state is ${stateBytes} bytes; the limit is ${MAX_TASK_STATE_BYTES}`
              );
            }
            return {
              state,
              ...(result?.runAt ? { runAt: new Date(result.runAt) } : {}),
            };
          } finally {
            signal?.removeEventListener('abort', onAbort);
            callback.close();
          }
        },
        cancel: async () => {
          callback?.close();
        },
      };
    },
  };
}

/**
 * Logs a task-wide condition (plugin refused, unavailable, state too new) once until it changes,
 * instead of once per run.
 */
export class TaskLogGate {
  private last?: string;
  constructor(private readonly logger: Logger) {}
  log(key: string, message: string) {
    if (this.last === key) return;
    this.last = key;
    this.logger.warn(message);
  }
  clear() {
    this.last = undefined;
  }
}

function toTaskData(instance: ConcreteTaskInstance): TaskInstanceData {
  const iso = (value: Date | string | null | undefined) =>
    value ? new Date(value).toISOString() : undefined;
  return {
    id: instance.id,
    type: instance.taskType,
    params: instance.params ?? {},
    state: instance.state ?? {},
    attempts: instance.attempts,
    ...(instance.schedule?.interval ? { schedule: { interval: instance.schedule.interval } } : {}),
    ...(iso(instance.runAt) ? { runAt: iso(instance.runAt) } : {}),
    ...(iso(instance.scheduledAt) ? { scheduledAt: iso(instance.scheduledAt) } : {}),
    startedAt: iso(instance.startedAt) ?? null,
    retryAt: iso(instance.retryAt) ?? null,
  };
}

/** `"10m"` to milliseconds. The manifest schema allows `<n>s`, `<n>m` and `<n>h`. */
export function durationMs(value: string) {
  const match = /^([1-9][0-9]*)([smh])$/.exec(value);
  if (!match) throw new Error(`invalid duration "${value}"`);
  const unit = { s: 1000, m: 60_000, h: 3_600_000 }[match[2] as 's' | 'm' | 'h'];
  return Number(match[1]) * unit;
}
