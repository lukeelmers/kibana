/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { Subscription, distinctUntilChanged, type Observable } from 'rxjs';
import type { CoreStart } from '@kbn/core/server';
import type { Logger } from '@kbn/logging';
import type { LicensingPluginStart } from '@kbn/licensing-plugin/server';
import type { FeatureFlagValue, SdkEvent } from '@kbn/platform-sdk';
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

/**
 * `featureFlags.changed`: for each plugin that subscribes to it, every flag it declares is watched
 * with Kibana's flag observable (with the declared fallback) and each new value is sent to that
 * plugin only. The first value is sent too; plugins that are not ready yet miss it and read the
 * flag at start.
 */
export function subscribeToFeatureFlagChanges(
  featureFlags: CoreStart['featureFlags'],
  plugins: Iterable<RegisteredPlugin>,
  callbacks: CallbackFactory,
  logger: Logger
): Subscription {
  const subscription = new Subscription();
  for (const plugin of plugins) {
    if (!plugin.manifest.events?.includes('featureFlags.changed')) continue;
    for (const flag of plugin.manifest.contributes.featureFlags ?? []) {
      const value$: Observable<FeatureFlagValue> =
        flag.type === 'boolean'
          ? featureFlags.getBooleanValue$(flag.key, flag.fallback as boolean)
          : flag.type === 'string'
            ? featureFlags.getStringValue$(flag.key, flag.fallback as string)
            : featureFlags.getNumberValue$(flag.key, flag.fallback as number);
      subscription.add(
        value$.pipe(distinctUntilChanged()).subscribe((value) => {
          const event: SdkEvent = { type: 'featureFlags.changed', data: { key: flag.key, value } };
          deliverEvent(event, [plugin], callbacks).catch((error) =>
            logger.error(`event delivery failed: ${error.message}`)
          );
        })
      );
    }
  }
  return subscription;
}
