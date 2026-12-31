/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { isIPv4 } from 'net';
import Path from 'path';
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

/** Manifest paths must be absolute: a relative one would depend on Kibana's working directory. */
const absolutePath = schema.string({
  minLength: 1,
  validate: (value) =>
    Path.isAbsolute(value) ? undefined : `must be an absolute path (got ${value})`,
});

/**
 * Path of the manifest file shipped with the plugin release that runs at this placement. Kibana
 * reads it at start and registers from it, so a plugin release ships its own manifest and never
 * needs a Kibana build with a matching copy. The file is untrusted input: Kibana admits it like a
 * remote's manifest, except for what the manifest bundled with the shell already has. Without it,
 * Kibana uses the manifest bundled with the plugin's Kibana shell, and the process must serve that
 * same manifest.
 */
const manifestPath = schema.maybe(absolutePath);

const permissionName = schema.string({
  validate: (value) =>
    SDK_PERMISSIONS.includes(value)
      ? undefined
      : `unknown permission; known: ${SDK_PERMISSIONS.join(', ')}`,
});

const allowPermissions = schema.arrayOf(permissionName, { defaultValue: [] });

/**
 * Permissions a release loaded from `manifestPath` may declare. Unset: the permissions of the
 * manifest bundled with the shell. A release that declares any other permission is refused.
 */
const releasePermissions = schema.maybe(schema.arrayOf(permissionName));

const urlPlacement = schema.object({
  url: pluginUrl,
  secret,
  manifestPath,
  allowPermissions: releasePermissions,
});

/**
 * A managed child process that is any executable (e.g. a Go binary). Kibana spawns `command` with
 * `args`, the same environment allowlist and SDK variables as a Node child, and the same readiness
 * line, health checks, restarts and stop sequence.
 */
const commandPlacement = schema.object({
  command: schema.string({ minLength: 1 }),
  args: schema.arrayOf(schema.string(), { defaultValue: [] }),
  cwd: schema.maybe(schema.string()),
  manifestPath,
  allowPermissions: releasePermissions,
});

const quotaOverride = schema.object({
  maxInFlight: schema.maybe(schema.number({ min: 1 })),
  ratePerSecond: schema.maybe(schema.number({ min: 1 })),
  burst: schema.maybe(schema.number({ min: 1 })),
});

export const configSchema = schema.object({
  /**
   * Where each SDK plugin runs, by plugin id. Defaults to `in_process`.
   * - `in_process`: in Kibana's process; every message still goes through JSON
   * - `child_process`: Kibana spawns the plugin's process entry and supervises it
   * - `{ url, secret, manifestPath?, allowPermissions? }`: an already running service
   * - `{ command, args, cwd?, manifestPath?, allowPermissions? }`: any executable Kibana spawns
   */
  placement: schema.recordOf(
    schema.string(),
    schema.oneOf([
      schema.literal('in_process'),
      schema.literal('child_process'),
      urlPlacement,
      commandPlacement,
    ]),
    { defaultValue: {} }
  ),
  /**
   * Plugins with no Kibana plugin shell: Kibana reads the manifest from disk and either connects to
   * `url` (with `secret`) or spawns `command` and supervises it (Kibana generates the secret).
   */
  remotes: schema.arrayOf(
    schema.object(
      {
        manifestPath: absolutePath,
        url: schema.maybe(pluginUrl),
        secret: schema.maybe(secret),
        command: schema.maybe(schema.string({ minLength: 1 })),
        args: schema.arrayOf(schema.string(), { defaultValue: [] }),
        cwd: schema.maybe(schema.string()),
        /** Delivered to the plugin at init. PoC: only checked to be an object. */
        config: schema.recordOf(schema.string(), schema.any(), { defaultValue: {} }),
        /**
         * Permissions the operator grants. A remote whose manifest declares a permission not listed
         * here is refused. Manifests bundled with a Kibana shell are trusted with theirs.
         */
        allowPermissions,
      },
      {
        validate: (remote) => {
          if (remote.command !== undefined && remote.url !== undefined) {
            return 'give either url (with secret) or command, not both';
          }
          if (remote.command === undefined && (remote.url === undefined || !remote.secret)) {
            return 'give url and secret, or command';
          }
        },
      }
    ),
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
    /**
     * Quotas per plugin: host calls in flight at once (counted from when the request headers are
     * authenticated, before the body is read), and a token bucket of calls per second. Over either:
     * `429 rate_limited`. Every plugin has its own bucket with these values; `quotas.<pluginId>`
     * overrides them for 1 plugin. `maxConnections` caps the listener connections 1 plugin may hold.
     * Together they keep 1 busy plugin from taking the others' share, within the listener's shared
     * limit of 512 connections (a connection is attributed to a plugin at its first authenticated
     * request; until then it only counts against the shared limit).
     *
     * Defaults: a busy plugin's contract call or route makes 3 to 5 host calls (nightshift's
     * `list`: find, plus logging), so 5000/s sustains about 1000 requests/s per plugin with a 10 s
     * burst allowance; 256 in flight covers 1 s of 250 ms Elasticsearch calls at that rate.
     */
    perPlugin: schema.object({
      maxInFlight: schema.number({ defaultValue: 256, min: 1 }),
      ratePerSecond: schema.number({ defaultValue: 5000, min: 1 }),
      burst: schema.number({ defaultValue: 10000, min: 1 }),
      maxConnections: schema.number({ defaultValue: 128, min: 1, max: 512 }),
    }),
    /** Per-plugin overrides of `perPlugin`, by plugin id. */
    quotas: schema.recordOf(schema.string(), quotaOverride, { defaultValue: {} }),
  }),
  /**
   * Largest response body Kibana reads from a plugin callback (route responses, contract results).
   * Task `state` is limited separately to 1 MiB.
   */
  maxPluginResponseBytes: schema.byteSize({ defaultValue: '16mb' }),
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
  /**
   * How long a request waits for a plugin that has not been ready yet (Kibana start) before
   * answering 503. Once a plugin was ready and is lost, callbacks fail at once with `unavailable`
   * while Kibana reconnects in the background.
   */
  requestReadyTimeout: schema.duration({ defaultValue: '30s' }),
  /** Interval of reconnect attempts to a url plugin that was ready and was lost. */
  reconnectInterval: schema.duration({ defaultValue: '1s' }),
  /**
   * Interval of the liveness and manifest probe of a ready url plugin (`GET /v1/manifest`,
   * compared by hash), so a service replaced by a process with another manifest is refused even
   * when no callback reaches it. 0 disables it. A callback that finds the service unavailable
   * also triggers the check.
   */
  urlProbeInterval: schema.duration({ defaultValue: '30s' }),
  /**
   * Interval of connect attempts to a plugin process that was refused as incompatible at connect
   * (it serves another manifest, plugin id or protocol). Deploying a matching process recovers
   * without restarting Kibana. A manifest Kibana refused at start (validation, negotiation) is
   * never retried: Kibana registered from it, so only a restart with another manifest changes it.
   */
  incompatibleRetryInterval: schema.duration({ defaultValue: '30s' }),
  /**
   * When a task run finds its plugin unavailable before the callback was delivered, the run is
   * rescheduled this much later without using an attempt (or at the next scheduled run, if sooner).
   */
  taskUnavailableRetryDelay: schema.duration({ defaultValue: '1m' }),
  /**
   * When a task run finds its plugin refused at start (a manifest Kibana refused, saved object
   * drift, a route conflict) or its stored state written by a newer release, the run is
   * rescheduled this much later without using an attempt, and logged once per state change. Only a
   * restart or another release changes these, so after one the tasks run again within this delay.
   * A process refused at connect follows `incompatibleRetryInterval` instead, like the routes.
   */
  taskIncompatibleRetryDelay: schema.duration({ defaultValue: '5m' }),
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
