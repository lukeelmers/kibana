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
  TaskPriority,
  type ConcreteTaskInstance,
  type TaskManagerSetupContract,
} from '@kbn/task-manager-plugin/server';
import type { CallbackFactory, OpenCallback } from './callbacks';
import type { RegisteredPlugin } from './registered_plugin';

/** Task Manager's default timeout, used when a task type does not declare one. */
const DEFAULT_TASK_TIMEOUT = '5m';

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
  /** How long a task run waits for the plugin to become ready. */
  readyTimeoutMs: number;
  logger: Logger;
}

/**
 * Registers what the manifest declares as data, at Kibana setup, before any plugin process runs:
 * saved object types (so migrations never wait for a child), Task Manager definitions whose runner
 * calls the plugin back, and EBT event types.
 */
export function registerContributions(plugin: RegisteredPlugin, deps: ContributionDeps) {
  const { contributes } = plugin.manifest;
  for (const type of contributes.savedObjectTypes ?? []) {
    // Driven by a static manifest, registered at setup for every placement and even when the
    // plugin cannot run, so the set of types does not depend on runtime state.
    // eslint-disable-next-line @kbn/eslint/no_conditional_saved_object_type_registration
    deps.core.savedObjects.registerType(toSavedObjectsType(type));
  }
  for (const event of contributes.telemetryEvents ?? []) {
    deps.core.analytics.registerEventType({
      eventType: event.eventType,
      schema: event.schema as any,
    });
  }
  const tasks = contributes.tasks ?? [];
  if (tasks.length > 0) {
    if (!deps.taskManager) {
      deps.logger.error(
        `SDK plugin "${plugin.id}" declares task types but Task Manager is not available; they are not registered`
      );
      return;
    }
    deps.taskManager.registerTaskDefinitions(
      Object.fromEntries(tasks.map((task) => [task.type, taskDefinition(plugin, task, deps)]))
    );
  }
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

/** A Task Manager definition whose runner calls the plugin in a background task scope. */
function taskDefinition(
  plugin: RegisteredPlugin,
  task: TaskTypeDeclaration,
  deps: ContributionDeps
) {
  const timeout = task.timeout ?? DEFAULT_TASK_TIMEOUT;
  return {
    title: task.title,
    ...(task.description ? { description: task.description } : {}),
    timeout,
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
          const backend = plugin.backend;
          if (!backend) {
            throw new PlatformSdkError('unavailable', `plugin "${plugin.id}" is not started`);
          }
          await backend.whenReady(deps.readyTimeoutMs);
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
            const result = await backend.call(
              'tasks_v1_run',
              { ...callback.envelope, task: toTaskData(taskInstance) },
              { timeoutMs: callback.timeoutMs, ...(signal ? { signal } : {}) }
            );
            return {
              state: result.state ?? taskInstance.state,
              ...(result.runAt ? { runAt: new Date(result.runAt) } : {}),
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
