/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * config@1
 *
 * The host delivers the plugin's validated configuration once, in the `plugin_init` callback.
 * Kibana validates it before delivery: with the plugin's own config schema for plugins that keep a
 * Kibana plugin shell, and against `manifest.config` (JSON Schema) for shell-less remotes.
 * Configuration does not change while the process runs; a change requires a restart.
 */

export interface ConfigModule<TConfig = unknown> {
  /** The validated plugin configuration. Synchronous: the value is local after init. */
  get(): TConfig;
}

/** Static facts about the host, delivered with the config at init. */
export interface HostInfo {
  /** The Kibana version, e.g. `9.4.0`. */
  kibanaVersion: string;
  /** Kibana build flavor, e.g. `traditional` or `serverless`. */
  buildFlavor: string;
  /** `true` when Kibana runs in development mode. Enables stacks in error envelopes. */
  dev: boolean;
}
