/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { isIPv4 } from 'net';
import { schema, type TypeOf } from '@kbn/config-schema';
import type { PluginConfigDescriptor } from '@kbn/core/server';
import { SDK_PERMISSIONS } from '@kbn/platform-sdk';

const LOOPBACK_NAMES = ['localhost', '::1', '[::1]'];

/** `localhost`, `::1`, or an IPv4 address in 127.0.0.0/8 (not a host name such as `127.evil.com`). */
export function isLoopback(host: string) {
  return LOOPBACK_NAMES.includes(host) || (isIPv4(host) && host.startsWith('127.'));
}

/**
 * Credentials travel as bearer values, so a plugin service that is not on this machine must be
 * reached over https.
 */
function validatePluginUrl(value: string) {
  const url = new URL(value);
  if (url.protocol === 'http:' && !isLoopback(url.hostname)) {
    return `plugin services on another host must use https (got ${value})`;
  }
}

const pluginUrl = schema.uri({ scheme: ['http', 'https'], validate: validatePluginUrl });
const secret = schema.string({ minLength: 32 });

const urlPlacement = schema.object({ url: pluginUrl, secret });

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
      url: pluginUrl,
      secret,
      /** Delivered to the plugin at init. PoC: only checked to be an object. */
      config: schema.recordOf(schema.string(), schema.any(), { defaultValue: {} }),
      /**
       * Permissions the operator grants. A remote gets a manifest permission only when it is also
       * listed here. Plugins with a Kibana plugin shell are trusted with their manifest.
       */
      allowPermissions: schema.arrayOf(
        schema.string({
          validate: (value) =>
            SDK_PERMISSIONS.includes(value)
              ? undefined
              : `unknown permission; known: ${SDK_PERMISSIONS.join(', ')}`,
        }),
        { defaultValue: [] }
      ),
    }),
    { defaultValue: [] }
  ),
  /** The plugin to host API listener. Not Kibana's public HTTP server. */
  hostApi: schema.object({
    /** Loopback only: credentials are bearer values and the listener has no TLS. */
    host: schema.string({
      defaultValue: '127.0.0.1',
      validate: (value) =>
        isLoopback(value) ? undefined : 'must be a loopback address (the host API has no TLS)',
    }),
    port: schema.number({ defaultValue: 0, min: 0, max: 65535 }),
    /** URL given to plugins when it differs from `http://<host>:<port>` (e.g. a TLS proxy). */
    publicUrl: schema.maybe(schema.uri({ scheme: ['http', 'https'] })),
    /**
     * Largest request body the host API reads. A route that declares a larger
     * `options.body.maxBytes` raises the limit for calls made in its scopes.
     */
    maxBodyBytes: schema.byteSize({ defaultValue: '1mb' }),
  }),
  childProcess: schema.object({
    /** How long a spawned process may take to print its readiness line and finish init and start. */
    startupTimeout: schema.duration({ defaultValue: '60s' }),
    /** Consecutive failed starts before giving up (routes then answer 503 until Kibana restarts). */
    maxRestarts: schema.number({ defaultValue: 10, min: 0 }),
    /** Interval of the liveness check (`GET /v1/health`) once the process is ready. 0 disables it. */
    healthCheckInterval: schema.duration({ defaultValue: '10s' }),
    /** V8 heap limit of each plugin process, in megabytes (`--max-old-space-size`). */
    maxOldSpaceSize: schema.maybe(schema.number({ min: 64 })),
  }),
  /** How long a request waits for a starting or restarting plugin before answering 503. */
  requestReadyTimeout: schema.duration({ defaultValue: '30s' }),
  /**
   * Deadline of a callback when its route declares no `options.timeout.idleSocket`. Matches
   * Kibana's default socket timeout. Lifecycle and event callbacks use it too.
   */
  callbackTimeout: schema.duration({ defaultValue: '2m' }),
  /** Upper bound of every scope's lifetime, whatever the route declares. */
  maxScopeLifetime: schema.duration({ defaultValue: '10m' }),
});

export type PlatformSdkHostConfig = TypeOf<typeof configSchema>;

export const config: PluginConfigDescriptor<PlatformSdkHostConfig> = {
  schema: configSchema,
};
