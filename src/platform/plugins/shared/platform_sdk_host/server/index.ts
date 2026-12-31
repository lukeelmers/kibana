/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { PluginInitializerContext } from '@kbn/core/server';
import type { PlatformSdkHostConfig } from './config';

export { config } from './config';
// Lets SDK plugins test that their declared saved object types match what they replace.
export { toSavedObjectsType } from './contributions';
export type {
  PlatformSdkHostSetup,
  PlatformSdkHostStart,
  PlatformSdkPluginHandle,
  ContractShell,
  RegisterPluginOptions,
} from './types';

export async function plugin(initContext: PluginInitializerContext<PlatformSdkHostConfig>) {
  const { PlatformSdkHostPlugin } = await import('./plugin');
  return new PlatformSdkHostPlugin(initContext);
}
