/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { PluginConfigDescriptor, PluginInitializerContext } from '@kbn/core/server';
import type { RemoteAppsConfig } from './config';
import { configSchema } from './config';

// Nothing is exposed to the browser through config: the browser gets what it needs, including
// allowIncompatible, from the registry the server builds (see REGISTRY_UI_SETTING).
export const config: PluginConfigDescriptor<RemoteAppsConfig> = {
  schema: configSchema,
};

export const plugin = async (initializerContext: PluginInitializerContext<RemoteAppsConfig>) => {
  const { RemoteAppsPlugin } = await import('./plugin');
  return new RemoteAppsPlugin(initializerContext);
};
