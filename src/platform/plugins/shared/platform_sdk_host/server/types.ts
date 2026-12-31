/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { Observable } from 'rxjs';
import type { IRouter, KibanaRequest, ServiceStatus } from '@kbn/core/server';
import type { Logger } from '@kbn/logging';
import type { PluginManifest } from '@kbn/platform-sdk';
import type { PluginDefinition } from '@kbn/platform-sdk-node';

export interface RegisterPluginOptions {
  /** The plugin id. The manifest Kibana loads for it must have the same `id`. */
  id: string;
  /**
   * The calling plugin's own router (`core.http.createRouter()`), so the routes declared in the
   * manifest are owned by that plugin (OAS, telemetry, deprecations) as before the port.
   */
  router: IRouter;
  /** The calling plugin's logger (`initContext.logger.get()`). Plugin records are logged under it. */
  logger: Logger;
  /**
   * The plugin artifact bundled with this Kibana build. Kibana registers from its manifest when
   * the plugin runs from this build (`in_process`, or `child_process` with the Node entry), and
   * when a `url` or `command` placement gives no `manifestPath` (then the process must be this
   * build). A placement with `manifestPath` runs a separately shipped release: Kibana reads that
   * manifest at start instead and admits it as untrusted input; this copy is the baseline that
   * release is compared with (permissions, route paths, names and model versions it already had
   * were reviewed in Kibana's repository).
   */
  bundled: BundledArtifact;
  /** The plugin's validated configuration, delivered at init. */
  config?: unknown;
  /** For plugins whose Kibana shell keeps a contract for other Kibana plugins (`contract` module). */
  contract?: ContractShell;
}

/** A plugin artifact shipped inside the Kibana build. Give `manifestPath` or `manifest`. */
export interface BundledArtifact {
  /** Absolute path of the artifact's manifest file (e.g. `require.resolve('./manifest.json')`). */
  manifestPath?: string;
  /** The manifest as data, for tests and plugins without a manifest file. */
  manifest?: PluginManifest;
  /** Loads the plugin definition for `in_process` placement. Not called otherwise. */
  load: () => Promise<PluginDefinition<any>>;
  /**
   * Absolute path of the Node process entry for `child_process` placement (calls `runPlugin`). Not
   * used when the placement gives a `command`.
   */
  entry: string;
}

/** The shell side of the `contract` module. */
export interface ContractShell {
  /**
   * Contract methods the shell forwards (its in-process consumers compile against them). The
   * manifest Kibana loads must declare each one, otherwise the plugin is refused at setup.
   */
  methods?: readonly string[];
  /** Contract events the shell handles. The manifest must declare each one. */
  events?: readonly string[];
  /**
   * Receives events the plugin emits (`contributes.contractEvents`). The plugin's emit call waits
   * for it. `request` is the KibanaRequest of the scope the plugin emitted from, if it was a
   * request scope.
   */
  onEvent?(
    event: string,
    data: unknown,
    context: { request?: KibanaRequest }
  ): Promise<void> | void;
}

/** What `registerPlugin` returns: how the shell calls into the plugin. */
export interface PlatformSdkPluginHandle {
  /**
   * The plugin's state as a Kibana service status (available when ready, degraded while starting,
   * reconnecting or refused, with the reason). Shells pass it to `core.status.set`.
   */
  status$: Observable<ServiceStatus>;
  /**
   * Calls a method declared in `contributes.contractMethods`. A `scope: request` method needs
   * `request` and runs as its user. Resolves when the plugin is ready and has answered.
   */
  invoke(method: string, args: unknown[], options?: { request?: KibanaRequest }): Promise<unknown>;
}

export interface PlatformSdkHostSetup {
  /**
   * Registers a plugin built on `@kbn/platform-sdk`. Call it from the plugin's `setup`. The host
   * registers its routes from the manifest right away; the plugin's code starts at Kibana start, in
   * the placement configured under `platformSdkHost.placement.<pluginId>`.
   */
  registerPlugin(options: RegisterPluginOptions): PlatformSdkPluginHandle;
}

// eslint-disable-next-line @typescript-eslint/no-empty-interface
export interface PlatformSdkHostStart {}

/** Any executable Kibana spawns for a `child_process` plugin, in place of the Node bootstrap. */
export interface ExecutableCommand {
  command: string;
  args: string[];
  cwd?: string;
}

/** A separately shipped release: its manifest file, and the permissions the operator allows it. */
export interface ReleaseSource {
  manifestPath?: string;
  allowPermissions?: string[];
}

export type Placement =
  | { mode: 'in_process' }
  | ({ mode: 'child_process'; executable?: ExecutableCommand } & ReleaseSource)
  | ({ mode: 'url'; url: string; secret: string } & ReleaseSource);
