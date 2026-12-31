/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { coreMock, httpServerMock } from '@kbn/core/server/mocks';
import { PlatformSdkError, type PluginManifest } from '@kbn/platform-sdk';
import { taskManagerMock } from '@kbn/task-manager-plugin/server/mocks';
import { TaskCost, TaskPriority } from '@kbn/task-manager-plugin/server';
// eslint-disable-next-line @kbn/imports/no_boundary_crossing
import { TaskTypeDictionary } from '@kbn/task-manager-plugin/server/task_type_dictionary';
// eslint-disable-next-line @kbn/imports/no_boundary_crossing
import { TaskValidator } from '@kbn/task-manager-plugin/server/task_validator';
import { createHarness } from './__fixtures__/harness';
import { durationMs, registerContributions, toSavedObjectsType } from './contributions';

const manifest: PluginManifest = {
  id: 'p',
  version: '1.0.0',
  protocol: 1,
  needs: { 'savedObjects.types': '1.0', tasks: '1.0', telemetry: '1.0' },
  contributes: {
    savedObjectTypes: [
      {
        name: 'p-thing',
        namespaceType: 'single',
        hidden: true,
        mappings: { dynamic: false, properties: { title: { type: 'keyword' } } },
        management: { importableAndExportable: false },
        modelVersions: {
          '1': {
            changes: [],
            schemas: {
              attributes: {
                type: 'object',
                properties: {
                  title: { type: 'string', maxLength: 5 },
                  kind: { type: 'string', enum: ['a', 'b'] },
                  tags: { type: 'array', items: { type: 'string' }, maxItems: 2 },
                  count: { type: 'integer', minimum: 0 },
                },
                required: ['title'],
              },
            },
          },
          '2': {
            changes: [{ type: 'mappings_addition', addedMappings: { kind: { type: 'keyword' } } }],
          },
        },
      },
    ],
    tasks: [
      {
        type: 'p:count',
        title: 'Count',
        timeout: '2m',
        maxAttempts: 1,
        cost: 'normal',
        priority: 'maintenance',
      },
    ],
    telemetryEvents: [
      { eventType: 'p_event', schema: { n: { type: 'long', _meta: { description: 'n' } } } },
    ],
  },
};

describe('toSavedObjectsType', () => {
  const type = toSavedObjectsType(manifest.contributes.savedObjectTypes![0]);

  it('keeps the declarative parts', () => {
    expect(type).toMatchObject({
      name: 'p-thing',
      hidden: true,
      namespaceType: 'single',
      mappings: { dynamic: false, properties: { title: { type: 'keyword' } } },
      management: { importableAndExportable: false },
    });
    expect(type.modelVersions).toMatchObject({
      2: { changes: [{ type: 'mappings_addition', addedMappings: { kind: { type: 'keyword' } } }] },
    });
  });

  it('turns the attribute schema into create and forward compatibility schemas', () => {
    const { create, forwardCompatibility } = (type.modelVersions as any)[1].schemas;
    expect(create.validate({ title: 'abc', kind: 'a', tags: ['x'], count: 2 })).toEqual({
      title: 'abc',
      kind: 'a',
      tags: ['x'],
      count: 2,
    });
    expect(() => create.validate({ title: 'abcdef' })).toThrow(/title/);
    expect(() => create.validate({ title: 'a', kind: 'c' })).toThrow(/kind/);
    expect(() => create.validate({ title: 'a', tags: ['1', '2', '3'] })).toThrow(/tags/);
    expect(() => create.validate({ title: 'a', count: 1.5 })).toThrow(/integer/);
    expect(() => create.validate({})).toThrow(/title/);
    expect(() => create.validate({ title: 'a', extra: 1 })).toThrow(/extra/);
    expect(forwardCompatibility.validate({ title: 'a', extra: 1 })).toEqual({ title: 'a' });
  });
});

describe('registerContributions', () => {
  const setupDeps = (pluginManifest: PluginManifest = manifest) => {
    const harness = createHarness();
    const core = coreMock.createSetup();
    const taskManager = taskManagerMock.createSetup();
    const plugin = harness.register(pluginManifest);
    registerContributions(plugin, {
      core,
      taskManager,
      callbacks: harness.callbacks,
      readyTimeoutMs: 1000,
      maxScopeLifetimeMs: 600_000,
      unavailableRetryDelayMs: 60_000,
      incompatibleRetryDelayMs: 3_600_000,
      connectRefusalRetryDelayMs: 30_000,
      logger: harness.logger,
    });
    const definition = taskManager.registerTaskDefinitions.mock.calls[0][0]['p:count'];
    return { harness, core, plugin, definition };
  };

  it('registers saved object types, EBT event types and task definitions at setup', () => {
    const { core, definition } = setupDeps();
    expect(core.savedObjects.registerType).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'p-thing' })
    );
    expect(core.analytics.registerEventType).toHaveBeenCalledWith({
      eventType: 'p_event',
      schema: { n: { type: 'long', _meta: { description: 'n' } } },
    });
    expect(definition).toMatchObject({
      title: 'Count',
      timeout: '2m',
      maxAttempts: 1,
      cost: TaskCost.Normal,
      priority: TaskPriority.Maintenance,
    });
  });

  const taskInstance = {
    id: 't1',
    taskType: 'p:count',
    params: {},
    state: { runs: 1 },
    attempts: 1,
    runAt: new Date('2026-12-30T00:00:00Z'),
    scheduledAt: new Date('2026-12-30T00:00:00Z'),
    startedAt: new Date('2026-12-30T00:00:01Z'),
    retryAt: null,
    schedule: { interval: '1h' },
    status: 'running',
    ownerId: null,
  } as any;

  it('runs a task by calling the plugin in a background task scope, then closes the scope', async () => {
    const { harness, plugin, definition } = setupDeps();
    const fakeRequest = httpServerMock.createKibanaRequest();
    let seenScope: any;
    plugin.backend = {
      whenReady: jest.fn().mockResolvedValue(undefined),
      call: jest.fn(async (_op: string, body: any) => {
        seenScope = harness.scopes.lookup(body.scope.token);
        return { state: { runs: 2 } };
      }),
    } as any;

    const result = await definition
      .createTaskRunner({ taskInstance, fakeRequest, signal: new AbortController().signal } as any)
      .run();

    expect(result).toEqual({ state: { runs: 2 } });
    const [operationId, body, options] = (plugin.backend!.call as jest.Mock).mock.calls[0];
    expect(operationId).toBe('tasks_v1_run');
    expect(body.scope).toMatchObject({
      kind: 'background',
      principal: null,
      task: { id: 't1', type: 'p:count', hasCredentials: true },
    });
    expect(body.task).toEqual({
      id: 't1',
      type: 'p:count',
      params: {},
      state: { runs: 1 },
      attempts: 1,
      schedule: { interval: '1h' },
      runAt: '2026-12-30T00:00:00.000Z',
      scheduledAt: '2026-12-30T00:00:00.000Z',
      startedAt: '2026-12-30T00:00:01.000Z',
      retryAt: null,
    });
    // The task timeout (2m), capped by maxScopeLifetime (60s in the harness).
    expect(options.timeoutMs).toBe(Math.min(durationMs('2m'), 60_000));
    expect(seenScope.state).toBe('open');
    expect(seenScope.scope.taskRequest).toBe(fakeRequest);
    expect(harness.scopes.size).toBe(0);
  });

  it('keeps the state when the plugin returns none, and fails the run when the plugin fails', async () => {
    const { plugin, definition } = setupDeps();
    plugin.backend = {
      whenReady: jest.fn().mockResolvedValue(undefined),
      call: jest.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('boom')),
    } as any;
    const runner = () =>
      definition.createTaskRunner({ taskInstance, signal: new AbortController().signal } as any);
    await expect(runner().run()).resolves.toEqual({ state: { runs: 1 } });
    await expect(runner().run()).rejects.toThrow('boom');
  });

  it('retries soon without using an attempt when the plugin is unavailable before delivery', async () => {
    const { plugin, definition } = setupDeps();
    const runner = () =>
      definition.createTaskRunner({ taskInstance, signal: new AbortController().signal } as any);
    const before = Date.now();
    for (const backend of [
      {
        whenReady: jest.fn().mockRejectedValue(new PlatformSdkError('unavailable', 'reconnecting')),
        call: jest.fn(),
      },
      {
        whenReady: jest.fn().mockResolvedValue(undefined),
        call: jest
          .fn()
          .mockRejectedValue(
            new PlatformSdkError('unavailable', 'ECONNREFUSED', { details: { delivered: false } })
          ),
      },
    ]) {
      plugin.backend = backend as any;
      const result: any = await runner().run();
      expect(result.state).toEqual({ runs: 1 });
      expect(result.taskRunError).toBeDefined();
      // 1h schedule, 60s retry delay: the retry comes first.
      expect(result.runAt.getTime()).toBeGreaterThanOrEqual(before + 60_000);
      expect(result.runAt.getTime()).toBeLessThan(before + 3_600_000);
    }
    // Delivered, then lost: a normal failed attempt (runs are at least once).
    plugin.backend = {
      whenReady: jest.fn().mockResolvedValue(undefined),
      call: jest
        .fn()
        .mockRejectedValue(
          new PlatformSdkError('unavailable', 'ECONNRESET', { details: { delivered: true } })
        ),
    } as any;
    await expect(runner().run()).rejects.toThrow('ECONNRESET');
  });

  it('retries a process refused at connect with the connect retries, and logs once per state change', async () => {
    const { harness, plugin, definition } = setupDeps();
    const runner = () =>
      definition.createTaskRunner({
        taskInstance: { ...taskInstance, schedule: { interval: '1d' } },
        signal: new AbortController().signal,
      } as any);
    plugin.backend = {
      whenReady: jest
        .fn()
        .mockRejectedValue(new PlatformSdkError('incompatible', 'another release is deployed')),
      call: jest.fn(),
    } as any;
    const before = Date.now();
    const warn = harness.logger.warn as jest.Mock;
    warn.mockClear();
    for (let run = 0; run < 3; run++) {
      const result: any = await runner().run();
      expect(result.taskRunError).toBeDefined();
      // The backend retries the connection every 30 s, so tasks recover with the routes.
      expect(result.runAt.getTime()).toBeGreaterThanOrEqual(before + 30_000);
      expect(result.runAt.getTime()).toBeLessThan(before + 60_000);
      expect(result.shouldValidate).toBe(false);
    }
    const refusalLogs = () =>
      warn.mock.calls.filter(([message]) => /is incompatible for its tasks/.test(message));
    expect(refusalLogs()).toHaveLength(1);
    // Another state is logged once too; recovering resets the gate.
    plugin.backend = {
      whenReady: jest.fn().mockRejectedValue(new PlatformSdkError('unavailable', 'reconnecting')),
      call: jest.fn(),
    } as any;
    await runner().run();
    await runner().run();
    expect(warn.mock.calls.filter(([m]) => /is unavailable for its tasks/.test(m))).toHaveLength(1);
    plugin.backend = {
      whenReady: jest.fn().mockResolvedValue(undefined),
      call: jest.fn().mockResolvedValue({}),
    } as any;
    await runner().run();
    plugin.backend = {
      whenReady: jest
        .fn()
        .mockRejectedValue(new PlatformSdkError('incompatible', 'another release is deployed')),
      call: jest.fn(),
    } as any;
    await runner().run();
    expect(refusalLogs()).toHaveLength(2);
    // Refused at start (only a restart changes it): the longer incompatible delay.
    plugin.manifestProblems.push('route conflicts: x');
    const refused: any = await runner().run();
    expect(refused.runAt.getTime()).toBeGreaterThanOrEqual(before + 3_600_000);
  });

  describe('task state schema versions', () => {
    const versioned: PluginManifest = {
      ...manifest,
      contributes: {
        ...manifest.contributes,
        tasks: [{ ...manifest.contributes.tasks![0], stateSchemaVersion: 2 }],
      },
    };

    it('registers 1 opaque state schema per version, so Task Manager stores the version', () => {
      const { definition } = setupDeps(versioned);
      const versions = definition.stateSchemaByVersion!;
      expect(Object.keys(versions)).toEqual(['1', '2']);
      const { schema, up } = versions[2];
      // Task Manager tightens the schema on writes; any keys still pass.
      expect(
        (schema as any).extendsDeep({ unknowns: 'forbid' }).validate({ any: { thing: 1 } })
      ).toEqual({
        any: { thing: 1 },
      });
      expect(up({ a: 1 })).toEqual({ a: 1 });
    });

    it('passes the stored version to the plugin and checks the version it returns', async () => {
      const { plugin, definition } = setupDeps(versioned);
      const call = jest.fn().mockResolvedValue({ state: { runs: 2 }, stateSchemaVersion: 2 });
      plugin.backend = { whenReady: jest.fn().mockResolvedValue(undefined), call } as any;
      const runner = (stateVersion?: number) =>
        definition.createTaskRunner({
          taskInstance: { ...taskInstance, stateVersion },
          signal: new AbortController().signal,
        } as any);
      await expect(runner(1).run()).resolves.toMatchObject({ state: { runs: 2 } });
      expect(call.mock.calls[0][1].task).toMatchObject({ stateSchemaVersion: 1 });
      await runner().run();
      expect(call.mock.calls[1][1].task.stateSchemaVersion).toBeUndefined();
      call.mockResolvedValueOnce({ state: {}, stateSchemaVersion: 3 });
      await expect(runner(2).run()).rejects.toThrow(
        'the run returned state at schema version 3; task type "p:count" declares 2'
      );
      call.mockResolvedValueOnce({ state: { runs: 3 } });
      await expect(runner(2).run()).rejects.toThrow(
        'the run returned state at schema version none; task type "p:count" declares 2'
      );
    });

    it('does not run a state written by a newer release, and keeps it', async () => {
      const { plugin, definition } = setupDeps(versioned);
      const call = jest.fn();
      plugin.backend = { whenReady: jest.fn().mockResolvedValue(undefined), call } as any;
      const result: any = await definition
        .createTaskRunner({
          taskInstance: { ...taskInstance, stateVersion: 3 },
          signal: new AbortController().signal,
        } as any)
        .run();
      expect(call).not.toHaveBeenCalled();
      expect(result.state).toEqual({ runs: 1 });
      expect(result.taskRunError).toBeDefined();
    });

    it('keeps the newer state version through Task Manager writes, so the guard holds on retry', async () => {
      const { harness, plugin, definition } = setupDeps(versioned);
      const call = jest.fn();
      plugin.backend = { whenReady: jest.fn().mockResolvedValue(undefined), call } as any;
      // Task Manager's own validator, as `bufferedTaskStore.partialUpdate` uses it on the write.
      const definitions = new TaskTypeDictionary(harness.logger);
      definitions.registerTaskDefinitions({ 'p:count': definition });
      const validator = new TaskValidator({
        definitions,
        allowReadingInvalidState: false,
        logger: harness.logger,
      });
      let stored = { ...taskInstance, stateVersion: 3 };
      for (let attempt = 0; attempt < 3; attempt++) {
        const result: any = await definition
          .createTaskRunner({ taskInstance: stored, signal: new AbortController().signal } as any)
          .run();
        expect(result.shouldValidate).toBe(false);
        const written = validator.getValidatedTaskInstanceForUpdating(
          { ...stored, state: result.state },
          { validate: result.shouldValidate ?? true }
        );
        stored = { ...stored, ...written };
        expect(stored.stateVersion).toBe(3);
      }
      expect(call).not.toHaveBeenCalled();
      // Without `shouldValidate: false`, Task Manager stamps this release's version (the bug).
      expect(
        validator.getValidatedTaskInstanceForUpdating(stored, { validate: true }).stateVersion
      ).toBe(2);
    });
  });

  it('refuses a task state over 1 MiB', async () => {
    const { plugin, definition } = setupDeps();
    plugin.backend = {
      whenReady: jest.fn().mockResolvedValue(undefined),
      call: jest.fn().mockResolvedValue({ state: { big: 'x'.repeat(1024 * 1024) } }),
    } as any;
    await expect(
      definition
        .createTaskRunner({ taskInstance, signal: new AbortController().signal } as any)
        .run()
    ).rejects.toThrow('task state is');
  });

  it('returns registration failures instead of throwing', () => {
    const harness = createHarness();
    const core = coreMock.createSetup();
    core.savedObjects.registerType.mockImplementation(() => {
      throw new Error("Type 'p-thing' is already registered");
    });
    const problems = registerContributions(harness.register(manifest), {
      core,
      taskManager: taskManagerMock.createSetup(),
      callbacks: harness.callbacks,
      readyTimeoutMs: 1000,
      maxScopeLifetimeMs: 600_000,
      unavailableRetryDelayMs: 60_000,
      logger: harness.logger,
    });
    expect(problems).toEqual([
      `cannot register saved object type "p-thing": Type 'p-thing' is already registered`,
    ]);
  });

  it('closes the scope when Task Manager cancels the run', async () => {
    const { harness, plugin, definition } = setupDeps();
    const controller = new AbortController();
    let token = '';
    plugin.backend = {
      whenReady: jest.fn().mockResolvedValue(undefined),
      call: jest.fn(
        (_op: string, body: any) =>
          new Promise((_resolve, reject) => {
            token = body.scope.token;
            controller.signal.addEventListener('abort', () => reject(new Error('aborted')));
          })
      ),
    } as any;
    const running = definition
      .createTaskRunner({ taskInstance, signal: controller.signal } as any)
      .run();
    while (!token) await new Promise((resolve) => setImmediate(resolve));
    expect(harness.scopes.lookup(token).state).toBe('open');
    controller.abort();
    await expect(running).rejects.toThrow('aborted');
    expect(harness.scopes.lookup(token).state).toBe('closed');
  });
});
