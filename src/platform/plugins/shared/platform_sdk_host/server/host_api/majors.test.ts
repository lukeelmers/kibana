/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import {
  HOST_OPERATIONS,
  negotiate,
  type HostDescriptor,
  type PluginManifest,
} from '@kbn/platform-sdk';
import { generateSecret } from '@kbn/platform-sdk-node';
import { NOTES_MODULE, notesModule, notesOperationTable } from '../__fixtures__/notes_module';
import { ScopeStore } from '../scopes';
import { HostApiDispatcher } from './dispatcher';
import { HOST_MODULES } from './modules';
import type { DispatchTarget } from './modules/types';

/** A host serving `versions` of the fixture module, and a plugin built against `needed`. */
function setup(versions: string[], needed: string) {
  const descriptor: HostDescriptor = {
    protocol: [1],
    modules: { [NOTES_MODULE]: versions, logging: ['1.0'] },
    info: { kibanaVersion: '9.4.0', buildFlavor: 'traditional', dev: false, instanceId: 'i' },
  };
  const manifest: PluginManifest = {
    id: 'p',
    version: '1.0.0',
    protocol: 1,
    needs: { [NOTES_MODULE]: needed },
    contributes: {},
  };
  const negotiation = negotiate(manifest, descriptor);
  const secret = generateSecret();
  const scopes = new ScopeStore();
  const target: DispatchTarget = {
    id: 'p',
    manifest,
    secret,
    relog: jest.fn(),
    hasPermission: () => false,
    emitContractEvent: jest.fn(),
    negotiatedVersion: (module) =>
      negotiation.ok && Object.hasOwn(negotiation.modules, module)
        ? negotiation.modules[module]
        : undefined,
  };
  const dispatcher = new HostApiDispatcher({
    modules: [...HOST_MODULES, notesModule],
    operationTable: notesOperationTable(HOST_OPERATIONS),
    isImplicit: (name) => name === 'logging',
    getTarget: (id) => (id === 'p' ? target : undefined),
    scopes,
    services: {
      getTaskManager: () => undefined,
      coreStart: () => {
        throw new Error('not used');
      },
      getLicensing: () => undefined,
      descriptor,
    },
  });
  const scope = scopes.openScope({
    pluginId: 'p',
    kind: 'background',
    lifetimeMs: 60_000,
    maxBodyBytes: 1024,
  });
  const call = (operationId: string, body: unknown) =>
    dispatcher.dispatch(operationId as never, body as never, { secret, scopeToken: scope.token });
  return { negotiation, call, dispatcher };
}

describe('2 majors of a module side by side', () => {
  it('negotiates each plugin onto the major it was built for', () => {
    expect(setup(['2.0', '1.1'], '1.0').negotiation).toMatchObject({
      ok: true,
      modules: { [NOTES_MODULE]: '1.1' },
    });
    expect(setup(['2.0', '1.1'], '2.0').negotiation).toMatchObject({
      ok: true,
      modules: { [NOTES_MODULE]: '2.0' },
    });
  });

  it('serves each major its own shape from 1 implementation', async () => {
    await expect(
      setup(['2.0', '1.1'], '1.0').call('example_notes_v1_get', { type: 'note', id: 'a' })
    ).resolves.toEqual({
      result: { type: 'note', id: 'a', attributes: { title: 'first' } },
    });
    await expect(
      setup(['2.0', '1.1'], '2.0').call('example_notes_v2_get', { ref: { type: 'note', id: 'a' } })
    ).resolves.toEqual({ object: { type: 'note', id: 'a', attributes: { title: 'first' } } });
  });

  it('refuses the other major to a plugin, in both directions', async () => {
    await expect(
      setup(['2.0', '1.1'], '1.0').call('example_notes_v2_get', { ref: { type: 'note', id: 'a' } })
    ).rejects.toMatchObject({
      code: 'forbidden',
      message: `plugin "p" negotiated ${NOTES_MODULE}@1.1; ${NOTES_MODULE}@2 operations are not available to it`,
    });
    await expect(
      setup(['2.0', '1.1'], '2.0').call('example_notes_v1_get', { type: 'note', id: 'a' })
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('makes a dropped major unreachable and refuses plugins that need it at negotiation', async () => {
    const dropped = setup(['2.0'], '1.0');
    expect(dropped.negotiation).toMatchObject({
      ok: false,
      reasons: [`plugin needs ${NOTES_MODULE}@1.0, host serves ${NOTES_MODULE}@2.0`],
    });
    // The handler still exists in the module file, but no path of major 1 is served any more.
    expect(dropped.dispatcher.operationAt('POST', `/v1/${NOTES_MODULE}@1/get`)).toBeUndefined();
    expect(dropped.dispatcher.operationAt('POST', `/v1/${NOTES_MODULE}@2/get`)).toBe(
      'example_notes_v2_get'
    );
    await expect(
      setup(['2.0'], '2.0').call('example_notes_v1_get', { type: 'note', id: 'a' })
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});
