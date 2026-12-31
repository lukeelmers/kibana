/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { TypeOf } from '@kbn/config-schema';
import { schema } from '@kbn/config-schema';

export const configSchema = schema.object({
  /** Directories that each contain a remote app's manifest.json and built bundle. */
  paths: schema.arrayOf(schema.string(), { defaultValue: [] }),
  /** Mount remote apps even when they are not compatible with this Kibana. For skew testing. */
  allowIncompatible: schema.boolean({ defaultValue: false }),
});

export type RemoteAppsConfig = TypeOf<typeof configSchema>;
