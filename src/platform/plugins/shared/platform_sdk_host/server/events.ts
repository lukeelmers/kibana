/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { distinctUntilChanged, type Subscription } from 'rxjs';
import type { Logger } from '@kbn/logging';
import type { LicensingPluginStart } from '@kbn/licensing-plugin/server';
import type { SdkEvent } from '@kbn/platform-sdk';
import type { CallbackFactory } from './callbacks';
import { toLicenseSnapshot } from './license';
import type { RegisteredPlugin } from './registered_plugin';

/**
 * Delivers 1 event to every ready plugin that lists its type in `manifest.events`, each in its own
 * background scope. Delivery is best effort: a plugin that is not ready misses the event (it reads
 * the current value from its next scope), and failures are logged.
 */
export async function deliverEvent(
  event: SdkEvent,
  plugins: Iterable<RegisteredPlugin>,
  callbacks: CallbackFactory
) {
  const deliveries = [...plugins]
    .filter((plugin) => plugin.manifest.events?.includes(event.type) && plugin.backend?.isReady)
    .map(async (plugin) => {
      const callback = await callbacks.openBackground(plugin);
      try {
        await plugin.backend!.call(
          'plugin_deliverEvents',
          { ...callback.envelope, events: [event] },
          { timeoutMs: callback.timeoutMs }
        );
      } catch (error) {
        plugin.logger.warn(`could not deliver event ${event.type}: ${error.message}`);
      } finally {
        callback.close();
      }
    });
  await Promise.all(deliveries);
}

/** `licensing.changed`: sent when the license signature changes. */
export function subscribeToLicenseChanges(
  licensing: LicensingPluginStart,
  plugins: () => Iterable<RegisteredPlugin>,
  callbacks: CallbackFactory,
  logger: Logger
): Subscription {
  return licensing.license$
    .pipe(distinctUntilChanged((a, b) => a.signature === b.signature))
    .subscribe((license) => {
      const event: SdkEvent = {
        type: 'licensing.changed',
        data: { license: toLicenseSnapshot(license) },
      };
      deliverEvent(event, plugins(), callbacks).catch((error) =>
        logger.error(`event delivery failed: ${error.message}`)
      );
    });
}
