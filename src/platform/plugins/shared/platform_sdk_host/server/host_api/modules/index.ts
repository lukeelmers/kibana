/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { contractModule } from './contract';
import { elasticsearchModule } from './elasticsearch';
import { featureFlagsModule } from './feature_flags';
import { hostModule } from './host';
import { identityModule } from './identity';
import { licensingModule } from './licensing';
import { loggingModule } from './logging';
import { savedObjectsModule } from './saved_objects';
import { tasksModule } from './tasks';
import { telemetryModule } from './telemetry';
import type { HostModule } from './types';

export type { DispatchTarget, HostCallContext, HostModule, HostServices } from './types';

/** The modules this host serves host operations for. Add a module by adding a file and a line. */
export const HOST_MODULES: readonly HostModule[] = [
  hostModule,
  loggingModule,
  elasticsearchModule,
  licensingModule,
  identityModule,
  savedObjectsModule,
  tasksModule,
  telemetryModule,
  featureFlagsModule,
  contractModule,
];
