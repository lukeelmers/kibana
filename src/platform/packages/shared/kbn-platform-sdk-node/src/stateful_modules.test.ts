/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type {
  CallbackEnvelope,
  HostOperationId,
  PluginInitRequest,
  PluginManifest,
  ScopeKind,
  TaskInstanceData,
} from '@kbn/platform-sdk';
import { generateSecret } from './auth';
import { definePlugin, type PluginImplementation, type Scope } from './define_plugin';
import type { HostCallOptions, HostTransport } from './host_transport';
import { PluginRuntime } from './runtime';
import { SavedObjectsClientError } from './saved_objects_client';

const secret = generateSecret();

const manifest: PluginManifest = {
  id: 'statefulPlugin',
  version: '1.0.0',
  protocol: 1,
  needs: {
    'savedObjects.types': '1.0',
    'savedObjects.client': '1.0',
    tasks: '1.0',
    telemetry: '1.0',
    featureFlags: '1.0',
    contract: '1.0',
  },
  permissions: ['savedObjects.internalUser'],
  contributes: {
    savedObjectTypes: [
      {
        name: 'stateful-thing',
        namespaceType: 'single',
        hidden: true,
        mappings: { dynamic: false, properties: { title: { type: 'keyword' } } },
      },
    ],
    tasks: [{ type: 'statefulPlugin:count', title: 'Count things' }],
    contractMethods: [
      { name: 'list', scope: 'request' },
      { name: 'cleanup', scope: 'background' },
    ],
    contractEvents: [{ name: 'changed' }],
    featureFlags: [{ key: 'stateful.flag', type: 'boolean', fallback: false }],
    telemetryEvents: [{ eventType: 'stateful_count', schema: {} }],
  },
};

let lastScope: Scope | undefined;

const implementation = (): PluginImplementation => ({
  tasks: {
    'statefulPlugin:count': async (task, scope) => {
      lastScope = scope;
      const finder = scope.savedObjects.asInternalUser.createPointInTimeFinder({
        type: 'stateful-thing',
        namespaces: ['*'],
        perPage: 2,
      });
      let count = 0;
      for await (const page of finder.find()) count += page.saved_objects.length;
      await scope.telemetry.reportEvent('stateful_count', { count });
      return { state: { runs: ((task.state.runs as number) ?? 0) + 1, count } };
    },
  },
  contract: {
    list: async (args, scope) => {
      lastScope = scope;
      const flag = await scope.featureFlags.getValue<boolean>('stateful.flag');
      const found = await scope.savedObjects.asCurrentUser.find({ type: 'stateful-thing' });
      await scope.contract.emit('changed', { args });
      return { flag, total: found.total, space: scope.space };
    },
    cleanup: async (args) => {
      if (args[0] === 'boom') {
        throw Object.assign(new Error('Source [x] not found'), {
          isBoom: true,
          output: { statusCode: 404 },
        });
      }
      return null;
    },
  },
});

class FakeTransport implements HostTransport {
  public calls: Array<{ operationId: string; body: any }> = [];
  public handlers: Partial<Record<HostOperationId, (body: any) => any>> = {};

  async call(operationId: HostOperationId, body: any, _options: HostCallOptions): Promise<any> {
    this.calls.push({ operationId, body });
    const handler = this.handlers[operationId];
    if (!handler) throw new Error(`no fake for ${operationId}`);
    return handler(body);
  }
}

const initRequest: PluginInitRequest = {
  pluginId: 'statefulPlugin',
  protocol: 1,
  modules: Object.fromEntries(Object.keys(manifest.needs).map((name) => [name, '1.0'])),
  config: {},
  host: {
    protocol: [1],
    modules: {},
    info: { kibanaVersion: '9.4.0', buildFlavor: 'traditional', dev: false, instanceId: 'i' },
  },
  logLevel: 'info',
  stdoutCaptured: true,
};

let counter = 0;
function envelope(kind: ScopeKind, task?: TaskInstanceData): CallbackEnvelope {
  counter++;
  return {
    host: { url: 'http://host.test', protocol: 1, instanceId: 'i' },
    scope: {
      id: `scope-${counter}`,
      token: generateSecret(),
      kind,
      deadline: Date.now() + 60_000,
      principal: kind === 'request' ? { username: 'elastic' } : null,
      ...(kind === 'request' ? { space: 'space-a' } : {}),
      locale: 'en',
      elasticsearch: { mode: 'proxy' },
      ...(task ? { task: { id: task.id, type: task.type, hasCredentials: true } } : {}),
    },
  };
}

const task: TaskInstanceData = {
  id: 'count-1',
  type: 'statefulPlugin:count',
  params: {},
  state: { runs: 2 },
  attempts: 1,
};

describe('stateful modules in the Node runtime', () => {
  let transport: FakeTransport;
  let runtime: PluginRuntime;

  const createRuntime = (impl: () => PluginImplementation) =>
    new PluginRuntime({
      definition: definePlugin({ manifest, setup: impl }),
      secret,
      transport,
      logSink: () => {},
    });

  beforeEach(async () => {
    transport = new FakeTransport();
    runtime = createRuntime(implementation);
    await runtime.handle('plugin_init', initRequest);
  });

  it('runs a task in a background scope, paging with a point in time, and returns the state', async () => {
    const pages = [
      {
        saved_objects: [
          { id: 'a', sort: [1] },
          { id: 'b', sort: [2] },
        ],
        pit_id: 'pit-2',
      },
      { saved_objects: [{ id: 'c', sort: [3] }], pit_id: 'pit-3' },
    ];
    transport.handlers.savedObjects_client_v1_openPointInTime = () => ({ result: { id: 'pit-1' } });
    transport.handlers.savedObjects_client_v1_find = () => ({ result: pages.shift() });
    transport.handlers.savedObjects_client_v1_closePointInTime = () => ({
      result: { succeeded: true },
    });
    transport.handlers.telemetry_v1_reportEvent = () => ({ ok: true });

    const result = await runtime.handle('tasks_v1_run', { ...envelope('background', task), task });

    expect(result).toEqual({ state: { runs: 3, count: 3 } });
    expect(lastScope?.task).toEqual({ id: 'count-1', type: task.type, hasCredentials: true });
    const finds = transport.calls.filter((c) => c.operationId === 'savedObjects_client_v1_find');
    expect(finds.map((c) => c.body.pit.id)).toEqual(['pit-1', 'pit-2']);
    expect(finds[0].body).toMatchObject({ as: 'internalUser', namespaces: ['*'], perPage: 2 });
    expect(finds[1].body.searchAfter).toEqual([2]);
    expect(transport.calls.at(-2)).toEqual({
      operationId: 'savedObjects_client_v1_closePointInTime',
      body: { as: 'internalUser', id: 'pit-3' },
    });
    expect(transport.calls.at(-1)).toEqual({
      operationId: 'telemetry_v1_reportEvent',
      body: { eventType: 'stateful_count', data: { count: 3 } },
    });
    expect(runtime.openScopeCount).toBe(0);
  });

  it('refuses a task run for an unknown type or a scope opened for another task', async () => {
    await expect(
      runtime.handle('tasks_v1_run', {
        ...envelope('background', task),
        task: { ...task, type: 'statefulPlugin:other' },
      })
    ).rejects.toMatchObject({ code: 'bad_request' });
    await expect(
      runtime.handle('tasks_v1_run', { ...envelope('background'), task })
    ).rejects.toMatchObject({
      code: 'bad_request',
      message: 'the scope was not opened for this task',
    });
    await expect(
      runtime.handle('tasks_v1_run', { ...envelope('request', task), task })
    ).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('serves a request contract method with flags, the current user client and events', async () => {
    transport.handlers.featureFlags_v1_getValue = ({ key }) => ({ key, value: true });
    transport.handlers.savedObjects_client_v1_find = () => ({
      result: { saved_objects: [], total: 4, page: 1, per_page: 20 },
    });
    transport.handlers.contract_v1_emit = () => ({ ok: true });

    const result = await runtime.handle('contract_v1_invoke', {
      ...envelope('request'),
      method: 'list',
      args: [{ q: 1 }],
    });

    expect(result).toEqual({ result: { flag: true, total: 4, space: 'space-a' } });
    expect(transport.calls.map((c) => c.operationId)).toEqual([
      'featureFlags_v1_getValue',
      'savedObjects_client_v1_find',
      'contract_v1_emit',
    ]);
    expect(transport.calls[1].body).toEqual({ as: 'currentUser', type: 'stateful-thing' });
    expect(transport.calls[2].body).toEqual({ event: 'changed', data: { args: [{ q: 1 }] } });
  });

  it('runs contract methods in the scope kind they declare', async () => {
    await expect(
      runtime.handle('contract_v1_invoke', { ...envelope('background'), method: 'list', args: [] })
    ).rejects.toMatchObject({ code: 'bad_request' });
    await expect(
      runtime.handle('contract_v1_invoke', { ...envelope('request'), method: 'cleanup', args: [] })
    ).rejects.toMatchObject({ code: 'bad_request' });
    await expect(
      runtime.handle('contract_v1_invoke', { ...envelope('background'), method: 'nope', args: [] })
    ).rejects.toMatchObject({ code: 'bad_request', message: 'unknown contract method "nope"' });
    await expect(
      runtime.handle('contract_v1_invoke', {
        ...envelope('background'),
        method: 'cleanup',
        args: [],
      })
    ).resolves.toEqual({ result: null });
  });

  it('keeps the HTTP status of an error a contract method throws', async () => {
    await expect(
      runtime.handle('contract_v1_invoke', {
        ...envelope('background'),
        method: 'cleanup',
        args: ['boom'],
      })
    ).rejects.toMatchObject({
      code: 'internal_error',
      message: 'Source [x] not found',
      details: { status: 404 },
    });
  });

  it('throws saved objects outcomes as SavedObjectsClientError', async () => {
    const runtime2 = createRuntime(() => ({
      ...implementation(),
      contract: {
        ...implementation().contract,
        list: async (_args, scope) => {
          try {
            await scope.savedObjects.asCurrentUser.get('stateful-thing', 'x');
          } catch (e) {
            return {
              isClientError: e instanceof SavedObjectsClientError,
              code: e.code,
              object: e.object,
            };
          }
        },
      },
    }));
    await runtime2.handle('plugin_init', initRequest);
    transport.handlers.savedObjects_client_v1_get = () => ({
      error: {
        code: 'notFound',
        statusCode: 404,
        error: 'Not Found',
        message: 'Saved object [stateful-thing/x] not found',
      },
    });
    await expect(
      runtime2.handle('contract_v1_invoke', { ...envelope('request'), method: 'list', args: [] })
    ).resolves.toEqual({
      result: {
        isClientError: true,
        code: 'notFound',
        object: { type: 'stateful-thing', id: 'x' },
      },
    });
  });

  it('refuses at setup when task runners or contract methods do not match the manifest', async () => {
    const broken = createRuntime(() => ({ ...implementation(), tasks: {} }));
    await expect(broken.handle('plugin_init', initRequest)).rejects.toMatchObject({
      message: expect.stringContaining('task implementations do not match the manifest'),
    });
    const extra = createRuntime(() => ({
      ...implementation(),
      contract: { ...implementation().contract, undeclared: async () => 1 },
    }));
    await expect(extra.handle('plugin_init', initRequest)).rejects.toMatchObject({
      message: expect.stringContaining('not declared: [undeclared]'),
    });
  });
});
