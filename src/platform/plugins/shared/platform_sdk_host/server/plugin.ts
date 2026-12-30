/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import Fs from 'fs';
import type {
  CoreSetup,
  CoreStart,
  IRouter,
  Plugin,
  PluginInitializerContext,
} from '@kbn/core/server';
import type { Logger } from '@kbn/logging';
import type { LicensingPluginStart } from '@kbn/licensing-plugin/server';
import {
  MODULE_CATALOG,
  PROTOCOL_VERSION,
  negotiate,
  validateManifest,
  type HostDescriptor,
  type PluginDefinition,
  type PluginManifest,
} from '@kbn/platform-sdk';
import { generateSecret } from '@kbn/platform-sdk-node';
import type { PlatformSdkHostConfig } from './config';
import { ChildProcessBackend } from './backends/child_process';
import { InProcessBackend } from './backends/in_process';
import type { PluginBackend } from './backends/types';
import { UrlBackend } from './backends/url';
import { HostApiDispatcher } from './host_api/dispatcher';
import { HostApiServer } from './host_api/server';
import { RegisteredPlugin } from './registered_plugin';
import { registerManifestRoutes } from './routes';
import { ScopeStore } from './scopes';
import type {
  Placement,
  PlatformSdkHostSetup,
  PlatformSdkHostStart,
  RegisterPluginOptions,
} from './types';

interface StartDeps {
  licensing?: LicensingPluginStart;
}

interface Registration {
  plugin: RegisteredPlugin;
  load?: () => Promise<PluginDefinition<any>>;
  entry?: string;
}

export class PlatformSdkHostPlugin
  implements Plugin<PlatformSdkHostSetup, PlatformSdkHostStart, object, StartDeps>
{
  private readonly logger: Logger;
  private readonly config: PlatformSdkHostConfig;
  private readonly descriptor: HostDescriptor;
  private readonly scopes = new ScopeStore();
  private readonly registrations = new Map<string, Registration>();
  private readonly dispatcher: HostApiDispatcher;
  private readonly apiServer: HostApiServer;
  private coreStart?: CoreStart;
  private licensing?: LicensingPluginStart;
  private router?: IRouter;
  private getStartServices?: CoreSetup<StartDeps>['getStartServices'];

  constructor(initContext: PluginInitializerContext<PlatformSdkHostConfig>) {
    this.logger = initContext.logger.get();
    this.config = initContext.config.get();
    const { packageInfo, mode } = initContext.env;
    this.descriptor = {
      protocol: [PROTOCOL_VERSION],
      // The host serves major 1 of every implemented module. A later host can list [2, 1].
      modules: Object.fromEntries(
        MODULE_CATALOG.filter((entry) => entry.status === 'implemented').map((entry) => [
          entry.name,
          [...entry.majors].sort((a, b) => b - a),
        ])
      ),
      info: {
        kibanaVersion: packageInfo.version,
        buildFlavor: packageInfo.buildFlavor,
        dev: mode.dev,
      },
    };
    this.dispatcher = new HostApiDispatcher({
      getTarget: (pluginId) => this.registrations.get(pluginId)?.plugin,
      scopes: this.scopes,
      getCoreStart: () => this.coreStart,
      getLicensing: () => this.licensing,
      descriptor: this.descriptor,
    });
    this.apiServer = new HostApiServer(this.dispatcher, this.logger.get('host_api'), {
      ...this.config.hostApi,
      dev: mode.dev,
    });
  }

  setup(core: CoreSetup<StartDeps>): PlatformSdkHostSetup {
    this.router = core.http.createRouter();
    this.getStartServices = core.getStartServices;

    for (const remote of this.config.remotes) {
      this.registerRemote(remote);
    }

    return {
      registerPlugin: (options) => this.register(options),
    };
  }

  private registerRemote(remote: PlatformSdkHostConfig['remotes'][number]) {
    let manifest: unknown;
    try {
      manifest = JSON.parse(Fs.readFileSync(remote.manifestPath, 'utf8'));
    } catch (error) {
      this.logger.error(`cannot read remote manifest ${remote.manifestPath}: ${error.message}`);
      return;
    }
    this.registerInternal({
      manifest: manifest as PluginManifest,
      placement: { mode: 'url', url: remote.url, secret: remote.secret },
      config: remote.config,
      source: remote.manifestPath,
    });
  }

  private register(options: RegisterPluginOptions) {
    const placement = this.placementFor(options.manifest?.id);
    this.registerInternal({
      manifest: options.manifest,
      placement,
      config: options.config,
      logger: options.logger,
      load: options.load,
      entry: options.entry,
      source: 'registerPlugin',
    });
  }

  private placementFor(pluginId: string): Placement {
    const configured = this.config.placement[pluginId];
    if (configured === undefined || configured === 'in_process') return { mode: 'in_process' };
    if (configured === 'child_process') return { mode: 'child_process' };
    return { mode: 'url', url: configured.url, secret: configured.secret };
  }

  private registerInternal({
    manifest,
    placement,
    config,
    logger,
    load,
    entry,
    source,
  }: {
    manifest: PluginManifest;
    placement: Placement;
    config?: unknown;
    logger?: Logger;
    load?: () => Promise<PluginDefinition<any>>;
    entry?: string;
    source: string;
  }) {
    const problems = validateManifest(manifest);
    if (problems.length > 0) {
      this.logger.error(`ignoring invalid SDK plugin manifest from ${source}: ${problems.join('; ')}`);
      return;
    }
    if (this.registrations.has(manifest.id)) {
      this.logger.error(`SDK plugin "${manifest.id}" is already registered; ignoring ${source}`);
      return;
    }
    if (placement.mode === 'in_process' && !load) {
      this.logger.error(`SDK plugin "${manifest.id}" has no loader, so it cannot run in_process`);
      return;
    }

    const negotiation = negotiate(manifest, this.descriptor);
    const plugin = new RegisteredPlugin(
      manifest,
      placement,
      placement.mode === 'url' ? placement.secret : generateSecret(),
      config,
      logger ?? this.logger.get(manifest.id),
      negotiation
    );
    if (!negotiation.ok) {
      // Logged once. The routes are still registered and answer 503 with the reason.
      this.logger.error(plugin.problem!.message);
    }
    this.registrations.set(manifest.id, { plugin, load, entry });

    registerManifestRoutes(this.router!, plugin, {
      scopes: this.scopes,
      getCoreStart: async () => (await this.getStartServices!())[0],
      getLicensing: () => this.licensing,
      requestReadyTimeoutMs: this.config.requestReadyTimeout.asMilliseconds(),
    });
    this.logger.debug(
      `registered SDK plugin ${manifest.id}@${manifest.version} (${placement.mode}, ` +
        `${manifest.contributes.routes?.length ?? 0} routes)`
    );
  }

  start(core: CoreStart, { licensing }: StartDeps): PlatformSdkHostStart {
    this.coreStart = core;
    this.licensing = licensing;

    const runnable = [...this.registrations.values()].filter((r) => r.plugin.negotiation.ok);
    const needsApiServer = runnable.some((r) => r.plugin.placement.mode !== 'in_process');
    // Not awaited: plugins start in the background and never block Kibana's start.
    // Backends exist right away so early requests wait for readiness instead of failing.
    const backends: PluginBackend[] = [];
    for (const registration of runnable) {
      const backend = this.createBackend(registration);
      if (backend) {
        registration.plugin.backend = backend;
        backends.push(backend);
      }
    }
    const apiReady = needsApiServer ? this.apiServer.start() : Promise.resolve();
    apiReady.then(
      () => backends.forEach((backend) => backend.start()),
      (error) => this.logger.error(`cannot start the platform SDK host API: ${error.message}`)
    );
    return {};
  }

  private createBackend({ plugin, load, entry }: Registration): PluginBackend | undefined {
    const hostUrl = () => (plugin.placement.mode === 'in_process' ? 'in-process:' : this.apiServer.url);
    const context = plugin.backendContext(this.descriptor, hostUrl);
    switch (plugin.placement.mode) {
      case 'in_process':
        return new InProcessBackend(context, this.dispatcher, load!);
      case 'child_process':
        if (!entry) {
          this.logger.error(`SDK plugin "${plugin.id}" has no process entry; cannot use child_process`);
          return undefined;
        }
        return new ChildProcessBackend(context, {
          entry,
          hostUrl,
          startupTimeoutMs: this.config.childProcess.startupTimeout.asMilliseconds(),
          maxRestarts: this.config.childProcess.maxRestarts,
        });
      case 'url':
        return new UrlBackend(context, plugin.placement.url);
    }
  }

  async stop() {
    this.scopes.closeAll();
    await Promise.all(
      [...this.registrations.values()].map((r) => r.plugin.backend?.stop() ?? Promise.resolve())
    );
    await this.apiServer.stop();
  }
}
