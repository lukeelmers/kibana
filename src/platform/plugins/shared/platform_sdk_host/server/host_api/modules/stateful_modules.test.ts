/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { BehaviorSubject } from 'rxjs';
import { SavedObjectsErrorHelpers } from '@kbn/core-saved-objects-server';
import { coreMock, httpServerMock, savedObjectsRepositoryMock } from '@kbn/core/server/mocks';
import type { PluginManifest } from '@kbn/platform-sdk';
import { generateSecret } from '@kbn/platform-sdk-node';
import { taskManagerMock } from '@kbn/task-manager-plugin/server/mocks';
import { ScopeStore, type HostScope } from '../../scopes';
import { HostApiDispatcher } from '../dispatcher';
import { HOST_MODULES } from '.';
import type { DispatchTarget } from './types';
import { servedModules } from '../../__fixtures__/harness';

const manifest: PluginManifest = {
  id: 'p',
  version: '1.0.0',
  protocol: 1,
  needs: {
    elasticsearch: '1.1',
    'savedObjects.types': '1.0',
    'savedObjects.client': '1.0',
    tasks: '1.0',
    telemetry: '1.0',
    featureFlags: '1.0',
    contract: '1.0',
  },
  contributes: {
    savedObjectTypes: [
      { name: 'p-thing', namespaceType: 'single', hidden: true, mappings: { properties: {} } },
    ],
    tasks: [{ type: 'p:count', title: 'Count' }],
    telemetryEvents: [
      { eventType: 'p_event', schema: { n: { type: 'long', _meta: { description: 'n' } } } },
    ],
    featureFlags: [{ key: 'p.flag', type: 'boolean', fallback: false }],
    contractEvents: [{ name: 'changed' }],
  },
};

function setup({ permissions = [] as string[], sdkPluginIds = ['p'] } = {}) {
  const secret = generateSecret();
  const scopes = new ScopeStore();
  const coreStart = coreMock.createStart();
  const taskManager = taskManagerMock.createStart();
  const emitContractEvent = jest.fn().mockResolvedValue(undefined);
  const target: DispatchTarget = {
    id: 'p',
    manifest,
    secret,
    relog: jest.fn(),
    hasPermission: (permission) => permissions.includes(permission),
    emitContractEvent,
  };
  const dispatcher = new HostApiDispatcher({
    modules: HOST_MODULES,
    getTarget: (id) => (id === 'p' ? target : undefined),
    scopes,
    services: {
      sdkPluginIds: () => sdkPluginIds,
      getTaskManager: () => taskManager,
      coreStart: () => coreStart,
      getLicensing: () => undefined,
      descriptor: { protocol: [1], modules: servedModules(), info: {} as any },
    },
  });
  const request = httpServerMock.createKibanaRequest();
  const open = (
    kind: 'request' | 'background',
    extra: Partial<Parameters<ScopeStore['openScope']>[0]> = {}
  ): HostScope =>
    scopes.openScope({
      pluginId: 'p',
      kind,
      ...(kind === 'request' ? { request } : {}),
      lifetimeMs: 60_000,
      maxBodyBytes: 1024,
      ...extra,
    });
  const credsFor = (scope: HostScope) => ({ secret, scopeToken: scope.token });
  return { dispatcher, coreStart, taskManager, request, open, credsFor, emitContractEvent };
}

describe('savedObjects.client', () => {
  it('uses the scoped client with only the own hidden types included, in request scopes only', async () => {
    const { dispatcher, coreStart, open, credsFor, request } = setup();
    const client = coreStart.savedObjects.getScopedClient(request);
    coreStart.savedObjects.getScopedClient.mockReturnValue(client);
    (client.get as jest.Mock).mockResolvedValue({
      id: '1',
      type: 'p-thing',
      attributes: { a: 1 },
      references: [],
    });

    await expect(
      dispatcher.dispatch(
        'savedObjects_client_v1_get',
        { as: 'currentUser', type: 'p-thing', id: '1' },
        credsFor(open('request'))
      )
    ).resolves.toEqual({
      result: { id: '1', type: 'p-thing', attributes: { a: 1 }, references: [] },
    });
    expect(coreStart.savedObjects.getScopedClient).toHaveBeenLastCalledWith(request, {
      includedHiddenTypes: ['p-thing'],
    });

    await expect(
      dispatcher.dispatch(
        'savedObjects_client_v1_get',
        { as: 'currentUser', type: 'p-thing', id: '1' },
        credsFor(open('background'))
      )
    ).rejects.toMatchObject({ code: 'not_available' });
  });

  it('returns saved objects errors as outcomes, with the status and message core produced', async () => {
    const { dispatcher, coreStart, open, credsFor, request } = setup();
    const client = coreStart.savedObjects.getScopedClient(request);
    coreStart.savedObjects.getScopedClient.mockReturnValue(client);
    (client.get as jest.Mock).mockRejectedValue(
      SavedObjectsErrorHelpers.createGenericNotFoundError('p-thing', '1')
    );
    await expect(
      dispatcher.dispatch(
        'savedObjects_client_v1_get',
        { as: 'currentUser', type: 'p-thing', id: '1' },
        credsFor(open('request'))
      )
    ).resolves.toEqual({
      error: {
        code: 'notFound',
        statusCode: 404,
        error: 'Not Found',
        message: 'Saved object [p-thing/1] not found',
      },
    });
  });

  it('needs the permission for internalUser, and limits it to the plugin own types', async () => {
    const denied = setup();
    await expect(
      denied.dispatcher.dispatch(
        'savedObjects_client_v1_find',
        { as: 'internalUser', type: 'p-thing' },
        denied.credsFor(denied.open('background'))
      )
    ).rejects.toMatchObject({ code: 'forbidden', message: expect.stringContaining('permission') });

    const { dispatcher, coreStart, open, credsFor } = setup({
      permissions: ['savedObjects.internalUser'],
    });
    const repository = savedObjectsRepositoryMock.create();
    repository.find.mockResolvedValue({ saved_objects: [], total: 0, page: 1, per_page: 20 });
    coreStart.savedObjects.createInternalRepository.mockReturnValue(repository);

    for (const type of ['dashboard', ['p-thing', 'config']]) {
      await expect(
        dispatcher.dispatch(
          'savedObjects_client_v1_find',
          { as: 'internalUser', type },
          credsFor(open('background'))
        )
      ).rejects.toMatchObject({ code: 'forbidden' });
    }
    expect(repository.find).not.toHaveBeenCalled();

    await expect(
      dispatcher.dispatch(
        'savedObjects_client_v1_find',
        {
          as: 'internalUser',
          type: 'p-thing',
          namespaces: ['*'],
          // Not part of the contract: refused, as the spec's additionalProperties: false says.
          rootSearchFields: ['x'],
        } as any,
        credsFor(open('background'))
      )
    ).rejects.toMatchObject({ code: 'bad_request', message: 'unknown fields: rootSearchFields' });
    await expect(
      dispatcher.dispatch(
        'savedObjects_client_v1_find',
        { as: 'internalUser', type: 'p-thing', namespaces: ['*'] },
        credsFor(open('background'))
      )
    ).resolves.toEqual({ result: { saved_objects: [], total: 0, page: 1, per_page: 20 } });
    expect(coreStart.savedObjects.createInternalRepository).toHaveBeenCalledWith(['p-thing']);
    expect(repository.find).toHaveBeenCalledWith({ type: 'p-thing', namespaces: ['*'] });
  });
});

describe('tasks', () => {
  it('schedules only declared task types, with the request credentials in a request scope', async () => {
    const { dispatcher, taskManager, open, credsFor, request } = setup({
      permissions: ['tasks.userCredentials'],
    });
    taskManager.get.mockRejectedValue(
      SavedObjectsErrorHelpers.createGenericNotFoundError('task', 't')
    );
    taskManager.ensureScheduled.mockResolvedValue({
      id: 't',
      taskType: 'p:count',
      schedule: { interval: '1h' },
      params: {},
      state: {},
    } as any);

    await expect(
      dispatcher.dispatch(
        'tasks_v1_ensureScheduled',
        { id: 't', type: 'other:count' },
        credsFor(open('background'))
      )
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      dispatcher.dispatch(
        'tasks_v1_ensureScheduled',
        { id: 't', type: 'p:count', credentials: 'request' },
        credsFor(open('background'))
      )
    ).rejects.toMatchObject({ code: 'not_available' });

    await expect(
      dispatcher.dispatch(
        'tasks_v1_ensureScheduled',
        {
          id: 't',
          type: 'p:count',
          schedule: { interval: '1h' },
          credentials: 'request',
          regenerateApiKey: true,
        },
        credsFor(open('request'))
      )
    ).resolves.toEqual({ task: { id: 't', type: 'p:count', schedule: { interval: '1h' } } });
    // "t" is outside the plugin's namespace: stored as "p:t".
    expect(taskManager.ensureScheduled).toHaveBeenCalledWith(
      { id: 'p:t', taskType: 'p:count', params: {}, state: {}, schedule: { interval: '1h' } },
      { request, regenerateApiKey: true }
    );
  });

  it('needs tasks.userCredentials to schedule with the end user credentials', async () => {
    const { dispatcher, taskManager, open, credsFor } = setup();
    await expect(
      dispatcher.dispatch(
        'tasks_v1_ensureScheduled',
        { id: 'p:t', type: 'p:count', credentials: 'request' },
        credsFor(open('request'))
      )
    ).rejects.toMatchObject({
      code: 'forbidden',
      message: 'plugin "p" does not have the "tasks.userCredentials" permission',
    });
    expect(taskManager.ensureScheduled).not.toHaveBeenCalled();
  });

  it('keeps task ids in the plugin namespace, so no plugin can claim another one', async () => {
    const { dispatcher, taskManager, open, credsFor } = setup({
      sdkPluginIds: ['p', 'nightshiftSources'],
    });
    taskManager.get.mockRejectedValue(
      SavedObjectsErrorHelpers.createGenericNotFoundError('task', 'x')
    );
    taskManager.ensureScheduled.mockImplementation(async (task) => task as any);
    const ids: Record<string, string> = {
      'nightshift-sources:source-volume-telemetry': 'p:nightshift-sources:source-volume-telemetry',
      'alerting-task': 'p:alerting-task',
      'p:mine': 'p:mine',
      'p-mine': 'p-mine',
      'p:p:twice': 'p:p:twice',
    };
    for (const [given, stored] of Object.entries(ids)) {
      await expect(
        dispatcher.dispatch(
          'tasks_v1_ensureScheduled',
          { id: given, type: 'p:count' },
          credsFor(open('background'))
        )
      ).resolves.toMatchObject({ task: { id: stored } });
    }
    await dispatcher.dispatch('tasks_v1_removeIfExists', { id: 'x' }, credsFor(open('background')));
    expect(taskManager.removeIfExists).toHaveBeenCalledWith('p:x');
  });

  it('refuses to touch a task id that belongs to another task type', async () => {
    const { dispatcher, taskManager, open, credsFor } = setup();
    taskManager.get.mockResolvedValue({ id: 'alerting-task', taskType: 'alerting:rule' } as any);
    for (const operationId of ['tasks_v1_removeIfExists', 'tasks_v1_runSoon'] as const) {
      await expect(
        dispatcher.dispatch(operationId, { id: 'alerting-task' }, credsFor(open('background')))
      ).rejects.toMatchObject({ code: 'forbidden' });
    }
    await expect(
      dispatcher.dispatch(
        'tasks_v1_ensureScheduled',
        { id: 'alerting-task', type: 'p:count' },
        credsFor(open('background'))
      )
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(taskManager.removeIfExists).not.toHaveBeenCalled();
    expect(taskManager.runSoon).not.toHaveBeenCalled();
    expect(taskManager.ensureScheduled).not.toHaveBeenCalled();
  });
});

describe('elasticsearch as taskUser', () => {
  it('runs as the task fake request in a task scope with credentials, and nowhere else', async () => {
    const { dispatcher, coreStart, open, credsFor } = setup();
    const taskRequest = httpServerMock.createKibanaRequest();
    const scoped = coreStart.elasticsearch.client.asScoped(taskRequest);
    (coreStart.elasticsearch.client.asScoped as jest.Mock).mockReturnValue(scoped);
    (scoped.asCurrentUser.transport.request as jest.Mock).mockResolvedValue({
      statusCode: 200,
      headers: {},
      body: { ok: 1 },
    });
    const body = {
      as: 'taskUser' as const,
      method: 'GET' as const,
      path: '/_security/_authenticate',
    };

    for (const scope of [open('request'), open('background')]) {
      await expect(
        dispatcher.dispatch('elasticsearch_v1_request', body, credsFor(scope))
      ).rejects.toMatchObject({ code: 'not_available' });
    }
    const taskScope = open('background', {
      task: { id: 't', type: 'p:count', hasCredentials: true },
      taskRequest,
    });
    await expect(
      dispatcher.dispatch('elasticsearch_v1_request', body, credsFor(taskScope))
    ).resolves.toMatchObject({ statusCode: 200, body: { ok: 1 } });
    expect(coreStart.elasticsearch.client.asScoped).toHaveBeenLastCalledWith(taskRequest);
  });
});

describe('telemetry, featureFlags and contract', () => {
  it('reports declared EBT events only', async () => {
    const { dispatcher, coreStart, open, credsFor } = setup();
    await expect(
      dispatcher.dispatch(
        'telemetry_v1_reportEvent',
        { eventType: 'other', data: {} },
        credsFor(open('background'))
      )
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      dispatcher.dispatch(
        'telemetry_v1_reportEvent',
        { eventType: 'p_event', data: { n: 1 } },
        credsFor(open('background'))
      )
    ).resolves.toEqual({ ok: true });
    expect(coreStart.analytics.reportEvent).toHaveBeenCalledWith('p_event', { n: 1 });
    // Validated by the host in every mode, and capped in size.
    for (const data of [{}, { n: 'one' }, { n: 1, extra: true }]) {
      await expect(
        dispatcher.dispatch(
          'telemetry_v1_reportEvent',
          { eventType: 'p_event', data },
          credsFor(open('background'))
        )
      ).rejects.toMatchObject({ code: 'bad_request' });
    }
    await expect(
      dispatcher.dispatch(
        'telemetry_v1_reportEvent',
        { eventType: 'p_event', data: { n: 1, pad: 'x'.repeat(70_000) } },
        credsFor(open('background'))
      )
    ).rejects.toMatchObject({ code: 'bad_request', message: expect.stringContaining('limit') });
    expect(coreStart.analytics.reportEvent).toHaveBeenCalledTimes(1);
  });

  it('evaluates declared flags with the declared fallback', async () => {
    const { dispatcher, coreStart, open, credsFor } = setup();
    coreStart.featureFlags.getBooleanValue$.mockReturnValue(new BehaviorSubject(true));
    await expect(
      dispatcher.dispatch(
        'featureFlags_v1_getValue',
        { key: 'p.flag' },
        credsFor(open('background'))
      )
    ).resolves.toEqual({ key: 'p.flag', value: true });
    expect(coreStart.featureFlags.getBooleanValue$).toHaveBeenCalledWith('p.flag', false);
    await expect(
      dispatcher.dispatch('featureFlags_v1_getValue', { key: 'x' }, credsFor(open('background')))
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('delivers declared contract events to the shell with the request of a request scope', async () => {
    const { dispatcher, open, credsFor, emitContractEvent, request } = setup();
    await expect(
      dispatcher.dispatch(
        'contract_v1_emit',
        { event: 'changed', data: { id: 1 } },
        credsFor(open('request'))
      )
    ).resolves.toEqual({ ok: true });
    expect(emitContractEvent).toHaveBeenCalledWith('changed', { id: 1 }, request);
    await expect(
      dispatcher.dispatch('contract_v1_emit', { event: 'nope', data: 1 }, credsFor(open('request')))
    ).rejects.toMatchObject({ code: 'forbidden' });
  });
});
