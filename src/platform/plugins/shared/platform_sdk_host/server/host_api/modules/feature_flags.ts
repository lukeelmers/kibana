/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { firstValueFrom } from 'rxjs';
import { PlatformSdkError } from '@kbn/platform-sdk';
import { defineOperation, type HostModule } from './types';

/**
 * featureFlags@1.0. Flags are declared in the manifest with their type and fallback, so Kibana
 * evaluates them exactly as `core.featureFlags.get<Type>Value$(key, fallback)` would. Changes reach
 * subscribed plugins as `featureFlags.changed` events (see `events.ts`).
 */
export const featureFlagsModule: HostModule = {
  name: 'featureFlags',
  version: '1.0',
  operations: [
    defineOperation({
      operationId: 'featureFlags_v1_getValue',
      scope: 'any',
      handler: async ({ plugin, services }, body) => {
        const key = body?.key;
        const flag = (plugin.manifest.contributes.featureFlags ?? []).find((f) => f.key === key);
        if (!flag) {
          throw new PlatformSdkError(
            'forbidden',
            `plugin "${plugin.id}" did not declare the feature flag "${key}"`
          );
        }
        const featureFlags = services.coreStart().featureFlags;
        // FeatureFlagsStart only has observables. Each host call is 1 evaluation, like the async
        // getters of the request handler context, so the first emission is the current value.
        // eslint-disable-next-line @kbn/eslint/no_feature_flag_snapshot
        const value = await firstValueFrom<boolean | string | number>(
          flag.type === 'boolean'
            ? featureFlags.getBooleanValue$(flag.key, flag.fallback as boolean)
            : flag.type === 'string'
              ? featureFlags.getStringValue$(flag.key, flag.fallback as string)
              : featureFlags.getNumberValue$(flag.key, flag.fallback as number)
        );
        return { key: flag.key, value };
      },
    }),
  ],
};
