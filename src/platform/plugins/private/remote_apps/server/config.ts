/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { isAbsolute } from 'path';
import type { TypeOf } from '@kbn/config-schema';
import { schema } from '@kbn/config-schema';

export const configSchema = schema.object({
  /**
   * Absolute paths of directories that each contain a remote's manifest.json and the files it
   * lists. This list is the operator's allowlist: nothing else is ever loaded.
   */
  paths: schema.arrayOf(
    schema.string({
      validate: (path) => (isAbsolute(path) ? undefined : `must be an absolute path: ${path}`),
    }),
    { defaultValue: [] }
  ),
  /**
   * Ids of remotes to mount even when they are not compatible with this Kibana. An operator escape
   * hatch: an incompatible remote can break its own page (missing SDK modules, a shared package
   * with a different API). It cannot affect other apps beyond what any remote can.
   */
  allowIncompatible: schema.arrayOf(schema.string(), { defaultValue: [] }),
});

export type RemoteAppsConfig = TypeOf<typeof configSchema>;
