/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { BehaviorSubject } from 'rxjs';
import { licenseMock } from '@kbn/licensing-plugin/common/licensing.mock';
import type { ILicense } from '@kbn/licensing-types';
import type { PluginManifest, SdkEvent } from '@kbn/platform-sdk';
import { definePlugin } from '@kbn/platform-sdk-node';
import { createHarness } from './__fixtures__/harness';
import { InProcessBackend } from './backends/in_process';
import { subscribeToLicenseChanges } from './events';

const manifest = (id: string, events?: string[]): PluginManifest => ({
  id,
  version: '1.0.0',
  protocol: 1,
  needs: { licensing: '1.0' },
  ...(events ? { events } : {}),
  contributes: {},
});

async function startPlugin(
  harness: ReturnType<typeof createHarness>,
  pluginManifest: PluginManifest
) {
  const received: Array<{ event: SdkEvent; kind: string; principal: unknown }> = [];
  const plugin = harness.register(pluginManifest);
  const backend = new InProcessBackend(
    harness.backendContext(plugin),
    harness.dispatcher,
    async () =>
      definePlugin({
        manifest: pluginManifest,
        setup: () => ({
          onEvent: (event, scope) => {
            received.push({ event, kind: scope.kind, principal: scope.principal });
          },
        }),
      })
  );
  plugin.backend = backend;
  backend.start();
  await backend.whenReady(5000);
  return received;
}

describe('licensing.changed events', () => {
  it('reaches subscribed plugins in a background scope, once per license change', async () => {
    const harness = createHarness();
    const subscribed = await startPlugin(harness, manifest('subscribed', ['licensing.changed']));
    const other = await startPlugin(harness, manifest('other'));
    const license$ = new BehaviorSubject<ILicense>(
      licenseMock.createLicense({ signature: 'a' } as any)
    );
    const subscription = subscribeToLicenseChanges(
      { ...harness.licensing, license$ },
      () => [...harness.plugins()],
      harness.callbacks,
      harness.logger
    );
    try {
      await new Promise((resolve) => setImmediate(resolve));
      license$.next(licenseMock.createLicense({ signature: 'a' } as any));
      license$.next(
        licenseMock.createLicense({ license: { type: 'gold' }, signature: 'b' } as any)
      );
      while (subscribed.length < 2 || harness.scopes.size > 0) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(subscribed.map(({ event }) => (event.data as any).license.signature)).toEqual([
        'a',
        'b',
      ]);
      expect(subscribed[1]).toMatchObject({
        kind: 'background',
        principal: null,
        event: { type: 'licensing.changed', data: { license: { type: 'gold' } } },
      });
      expect(other).toEqual([]);
      expect(harness.scopes.size).toBe(0);
    } finally {
      subscription.unsubscribe();
    }
  });
});
