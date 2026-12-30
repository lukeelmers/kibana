/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { Logger } from '@kbn/logging';
import type { PluginDefinition, PluginManifest } from '@kbn/platform-sdk';

export interface RegisterPluginOptions {
  /** The plugin manifest, as data. Registration happens from it, synchronously. */
  manifest: PluginManifest;
  /** Loads the plugin definition for `in_process` placement. Not called otherwise. */
  load: () => Promise<PluginDefinition<any>>;
  /** Absolute path of the process entry for `child_process` placement (calls `runPlugin`). */
  entry: string;
  /** The plugin's validated configuration, delivered at init. */
  config?: unknown;
  /** Logger for the plugin's own records. Defaults to a child of the host logger. */
  logger?: Logger;
}

export interface PlatformSdkHostSetup {
  /**
   * Registers a plugin built on `@kbn/platform-sdk`. Call it from the plugin's `setup`. The host
   * registers its routes from the manifest right away; the plugin's code starts at Kibana start, in
   * the placement configured under `platformSdkHost.placement.<pluginId>`.
   */
  registerPlugin(options: RegisterPluginOptions): void;
}

// eslint-disable-next-line @typescript-eslint/no-empty-interface
export interface PlatformSdkHostStart {}

export type Placement =
  | { mode: 'in_process' }
  | { mode: 'child_process' }
  | { mode: 'url'; url: string; secret: string };
