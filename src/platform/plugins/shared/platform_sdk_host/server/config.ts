/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { schema, type TypeOf } from '@kbn/config-schema';
import type { PluginConfigDescriptor } from '@kbn/core/server';

const urlPlacement = schema.object({
  url: schema.uri({ scheme: ['http', 'https'] }),
  secret: schema.string({ minLength: 32 }),
});

export const configSchema = schema.object({
  /**
   * Where each SDK plugin runs, by plugin id. Defaults to `in_process`.
   * - `in_process`: in Kibana's process; every message still goes through JSON
   * - `child_process`: Kibana spawns the plugin's process entry and supervises it
   * - `{ url, secret }`: an already running service
   */
  placement: schema.recordOf(
    schema.string(),
    schema.oneOf([schema.literal('in_process'), schema.literal('child_process'), urlPlacement]),
    { defaultValue: {} }
  ),
  /** Plugins with no Kibana plugin shell: Kibana reads the manifest from disk and connects to `url`. */
  remotes: schema.arrayOf(
    schema.object({
      manifestPath: schema.string(),
      url: schema.uri({ scheme: ['http', 'https'] }),
      secret: schema.string({ minLength: 32 }),
      /** Delivered to the plugin at init. PoC: only checked to be an object. */
      config: schema.recordOf(schema.string(), schema.any(), { defaultValue: {} }),
    }),
    { defaultValue: [] }
  ),
  /** The plugin to host API listener. Not Kibana's public HTTP server. */
  hostApi: schema.object({
    host: schema.string({ defaultValue: '127.0.0.1' }),
    port: schema.number({ defaultValue: 0, min: 0, max: 65535 }),
    /** URL given to plugins when it differs from `http://<host>:<port>` (e.g. behind a proxy). */
    publicUrl: schema.maybe(schema.uri({ scheme: ['http', 'https'] })),
  }),
  childProcess: schema.object({
    /** How long a spawned process may take to print its readiness line and finish init. */
    startupTimeout: schema.duration({ defaultValue: '60s' }),
    /** Consecutive failed starts before giving up (routes then answer 503). */
    maxRestarts: schema.number({ defaultValue: 10, min: 0 }),
  }),
  /** How long a request waits for a starting or restarting plugin before answering 503. */
  requestReadyTimeout: schema.duration({ defaultValue: '30s' }),
});

export type PlatformSdkHostConfig = TypeOf<typeof configSchema>;

export const config: PluginConfigDescriptor<PlatformSdkHostConfig> = {
  schema: configSchema,
};
