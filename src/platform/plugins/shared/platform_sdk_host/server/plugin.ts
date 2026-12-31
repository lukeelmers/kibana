/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { BehaviorSubject, of, type Subscription } from 'rxjs';
import type {
  CoreSetup,
  CoreStart,
  IRouter,
  Plugin,
  PluginInitializerContext,
} from '@kbn/core/server';
import { i18n } from '@kbn/i18n';
import type { Logger } from '@kbn/logging';
import type { LicensingPluginStart } from '@kbn/licensing-plugin/server';
import type {
  TaskManagerSetupContract,
  TaskManagerStartContract,
} from '@kbn/task-manager-plugin/server';
import { ServiceStatusLevels, type ServiceStatus } from '@kbn/core/server';
import {
  MODULE_CATALOG,
  PROTOCOL_VERSION,
  PlatformSdkError,
  type HostDescriptor,
  type PluginManifest,
  type SdkErrorBody,
} from '@kbn/platform-sdk';
import { generateSecret, type PluginDefinition } from '@kbn/platform-sdk-node';
import { Admission } from './admission';
import type { PlatformSdkHostConfig } from './config';
import { ChildProcessBackend } from './backends/child_process';
import { InProcessBackend } from './backends/in_process';
import type { BackendContext, PluginBackend } from './backends/types';
import { UrlBackend } from './backends/url';
import { CallbackFactory } from './callbacks';
import { registerContributions } from './contributions';
import { invokeContract, toBoom } from './contract_client';
import { checkSavedObjectDrift } from './drift';
import { subscribeToFeatureFlagChanges, subscribeToLicenseChanges } from './events';
import { HostApiDispatcher } from './host_api/dispatcher';
import { HOST_MODULES } from './host_api/modules';
import { PluginQuotas } from './host_api/quota';
import { HostApiServer } from './host_api/server';
import { registerIntrospectionRoute, type RefusedManifest } from './introspection';
import { manifestHash, readManifestFile } from './manifest_source';
import { RegisteredPlugin } from './registered_plugin';
import { registerManifestRoutes, registerPlaceholderRoutes } from './routes';
import { ScopeStore } from './scopes';
import type {
  Placement,
  PlatformSdkHostSetup,
  PlatformSdkHostStart,
  PlatformSdkPluginHandle,
  RegisterPluginOptions,
} from './types';

interface SetupDeps {
  taskManager?: TaskManagerSetupContract;
}

interface StartDeps {
  licensing?: LicensingPluginStart;
  taskManager?: TaskManagerStartContract;
}

interface Registration {
  plugin: RegisteredPlugin;
  load?: () => Promise<PluginDefinition<any>>;
  entry?: string;
}

/** Base URL sent to in-process plugins while the host API listener is not running. */
const IN_PROCESS_HOST_URL = 'in-process:';

export class PlatformSdkHostPlugin implements Plugin<
  PlatformSdkHostSetup,
  PlatformSdkHostStart,
  SetupDeps,
  StartDeps
> {
  private readonly logger: Logger;
  private readonly config: PlatformSdkHostConfig;
  private readonly dist: boolean;
  private readonly descriptor: HostDescriptor;
  private readonly scopes = new ScopeStore();
  private readonly registrations = new Map<string, Registration>();
  private readonly dispatcher: HostApiDispatcher;
  private readonly apiServer: HostApiServer;
  private readonly callbacks: CallbackFactory;
  private readonly admission: Admission;
  /** Manifests refused before a plugin could be registered (unreadable, structurally invalid). */
  private readonly refusedManifests: RefusedManifest[] = [];
  /** The host's own status: degraded while any SDK plugin is not ready, with the reasons. */
  private readonly status$ = new BehaviorSubject<ServiceStatus>({
    level: ServiceStatusLevels.available,
    summary: 'no SDK plugins registered',
  });
  private readonly statusSubscriptions: Subscription[] = [];
  private apiServerStarted = false;
  private setupDone = false;
  private coreStart?: CoreStart;
  private licensing?: LicensingPluginStart;
  private taskManager?: TaskManagerStartContract;
  private licenseSubscription?: Subscription;
  private featureFlagSubscription?: Subscription;
  private coreSetup?: CoreSetup<StartDeps>;
  private taskManagerSetup?: TaskManagerSetupContract;
  private hostRouter?: IRouter;
  private getStartServices?: CoreSetup<StartDeps>['getStartServices'];

  constructor(initContext: PluginInitializerContext<PlatformSdkHostConfig>) {
    this.logger = initContext.logger.get();
    this.config = initContext.config.get();
    const { packageInfo, mode, instanceUuid } = initContext.env;
    this.dist = packageInfo.dist;
    this.descriptor = {
      protocol: [PROTOCOL_VERSION],
      // A later host can serve several majors of a module, e.g. ["2.0", "1.4"].
      modules: Object.fromEntries(
        MODULE_CATALOG.filter((entry) => entry.status === 'implemented').map((entry) => [
          entry.name,
          [...entry.versions],
        ])
      ),
      info: {
        kibanaVersion: packageInfo.version,
        buildFlavor: packageInfo.buildFlavor,
        dev: mode.dev,
        instanceId: instanceUuid,
      },
    };
    this.admission = new Admission({
      maxScopeLifetimeMs: this.config.maxScopeLifetime.asMilliseconds(),
    });
    this.dispatcher = new HostApiDispatcher({
      modules: HOST_MODULES,
      getTarget: (pluginId) => this.registrations.get(pluginId)?.plugin,
      scopes: this.scopes,
      quotas: new PluginQuotas(
        this.config.hostApi.perPlugin,
        undefined,
        this.config.hostApi.quotas
      ),
      services: {
        sdkPluginIds: () => [...this.registrations.keys()],
        coreStart: () => {
          if (!this.coreStart) {
            throw new PlatformSdkError('unavailable', 'Kibana has not started yet');
          }
          return this.coreStart;
        },
        getLicensing: () => this.licensing,
        getTaskManager: () => this.taskManager,
        descriptor: this.descriptor,
      },
    });
    this.apiServer = new HostApiServer(this.dispatcher, this.logger.get('host_api'), {
      host: this.config.hostApi.host,
      port: this.config.hostApi.port,
      publicUrl: this.config.hostApi.publicUrl,
      dev: mode.dev,
    });
    this.callbacks = new CallbackFactory({
      scopes: this.scopes,
      hostUrl: () => (this.apiServerStarted ? this.apiServer.url : IN_PROCESS_HOST_URL),
      instanceId: instanceUuid,
      getLicensing: () => this.licensing,
      locale: () => i18n.getLocale(),
      callbackTimeoutMs: this.config.callbackTimeout.asMilliseconds(),
      maxScopeLifetimeMs: this.config.maxScopeLifetime.asMilliseconds(),
      maxBodyBytes: this.config.hostApi.maxBodyBytes.getValueInBytes(),
    });
  }

  setup(core: CoreSetup<StartDeps>, { taskManager }: SetupDeps): PlatformSdkHostSetup {
    this.hostRouter = core.http.createRouter();
    this.getStartServices = core.getStartServices;
    this.coreSetup = core;
    this.taskManagerSetup = taskManager;
    core.status.set(this.status$);
    registerIntrospectionRoute(this.hostRouter, () => ({
      host: this.descriptor,
      plugins: [...this.registrations.values()].map(({ plugin }) => plugin),
      refused: this.refusedManifests,
    }));

    for (const remote of this.config.remotes) {
      this.registerRemote(remote);
    }
    // Dependent plugins run their setup after this one; registration closes at start.
    return {
      registerPlugin: (options) => this.register(options),
    };
  }

  private registerRemote(remote: PlatformSdkHostConfig['remotes'][number]) {
    let manifest: unknown;
    try {
      manifest = readManifestFile(remote.manifestPath);
    } catch (error) {
      this.refuse({ source: remote.manifestPath, problems: [`cannot read: ${error.message}`] });
      return;
    }
    const id = (manifest as PluginManifest)?.id;
    this.registerInternal({
      manifest: manifest as PluginManifest,
      placement: remote.command
        ? {
            mode: 'child_process',
            executable: {
              command: remote.command,
              args: remote.args,
              ...(remote.cwd ? { cwd: remote.cwd } : {}),
            },
          }
        : { mode: 'url', url: remote.url!, secret: remote.secret! },
      config: remote.config,
      router: this.hostRouter!,
      logger: this.logger.get(
        typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id) ? id : 'remote'
      ),
      allowPermissions: remote.allowPermissions,
      source: remote.manifestPath,
      remote: true,
    });
  }

  private register(options: RegisterPluginOptions): PlatformSdkPluginHandle {
    if (this.setupDone) {
      throw new Error(`platformSdkHost.registerPlugin(${options.id}) must be called during setup`);
    }
    const placement = this.placementFor(options.id);
    const loaded = this.loadManifest(options, placement);
    let plugin: RegisteredPlugin | undefined;
    if (loaded) {
      plugin = this.registerInternal({
        manifest: loaded.manifest,
        placement,
        config: options.config,
        router: options.router,
        logger: options.logger,
        load: options.bundled.load,
        entry: options.bundled.entry,
        source: loaded.source,
        shellProblems: shellProblems(options, loaded.manifest),
      });
    }
    if (plugin) plugin.contractShell = options.contract;
    return {
      status$: plugin
        ? plugin.status$.asObservable()
        : of({
            level: ServiceStatusLevels.degraded,
            summary: `SDK plugin "${options.id}" was refused at setup (see the error logged)`,
          }),
      invoke: async (method, args, invokeOptions = {}) => {
        if (!plugin) {
          throw toBoom(
            new PlatformSdkError(
              'incompatible',
              `SDK plugin "${options.id}" was not registered (see the error logged at setup)`,
              { details: { reason: 'invalid_manifest' } }
            )
          );
        }
        return invokeContract(plugin, method, args, invokeOptions, {
          callbacks: this.callbacks,
          getCoreStart: async () => (await this.getStartServices!())[0],
          readyTimeoutMs: this.config.requestReadyTimeout.asMilliseconds(),
        });
      },
    };
  }

  /**
   * The manifest Kibana registers for a plugin with a shell: the 1 shipped with the artifact that
   * runs at its placement. A `url` or `command` placement with `manifestPath` runs a separately
   * shipped artifact, so its manifest file is read (at start, synchronously: registration happens
   * now). Otherwise the artifact is the 1 bundled with this Kibana build.
   */
  private loadManifest(
    options: RegisterPluginOptions,
    placement: Placement
  ): { manifest: PluginManifest; source: string } | undefined {
    const external =
      placement.mode === 'url' || (placement.mode === 'child_process' && placement.executable)
        ? placement.manifestPath
        : undefined;
    const path = external ?? options.bundled.manifestPath;
    let manifest: unknown = options.bundled.manifest;
    if (path !== undefined) {
      try {
        manifest = readManifestFile(path);
      } catch (error) {
        this.refuse({ id: options.id, source: path, problems: [`cannot read: ${error.message}`] });
        return undefined;
      }
    }
    const source = path ?? 'registerPlugin (bundled manifest)';
    if ((manifest as PluginManifest)?.id !== options.id) {
      this.refuse({
        id: options.id,
        source,
        problems: [`the manifest is for plugin "${(manifest as PluginManifest)?.id}"`],
      });
      return undefined;
    }
    return { manifest: manifest as PluginManifest, source };
  }

  /** Logs and records a manifest refused before a plugin could be registered. */
  private refuse(refused: RefusedManifest) {
    this.logger.error(
      `SDK plugin${refused.id ? ` "${refused.id}"` : ''} from ${refused.source} is disabled, its ` +
        `manifest was refused: ${refused.problems.join('; ')}`
    );
    this.refusedManifests.push(refused);
    this.updateStatus();
  }

  /** Recomputes the host's status from every plugin's state. */
  private updateStatus() {
    const plugins = [...this.registrations.values()].map(({ plugin }) => plugin);
    const notReady = plugins.filter((plugin) => plugin.state.state !== 'ready');
    const problems = [
      ...notReady.map((plugin) => `${plugin.id}: ${plugin.state.state}`),
      ...this.refusedManifests.map((r) => `${r.id ?? r.source}: refused`),
    ];
    this.status$.next(
      problems.length === 0
        ? {
            level: ServiceStatusLevels.available,
            summary: `${plugins.length} SDK plugins ready`,
          }
        : {
            level: ServiceStatusLevels.degraded,
            summary: `SDK plugins not ready: ${problems.join(', ')} (GET /internal/platform_sdk/plugins)`,
            meta: {
              plugins: Object.fromEntries(plugins.map((plugin) => [plugin.id, plugin.state])),
            },
          }
    );
  }

  private placementFor(pluginId: string): Placement {
    const configured = this.config.placement[pluginId];
    if (configured === undefined || configured === 'in_process') return { mode: 'in_process' };
    if (configured === 'child_process') return { mode: 'child_process' };
    const manifestPath = configured.manifestPath ? { manifestPath: configured.manifestPath } : {};
    if ('command' in configured) {
      return {
        mode: 'child_process',
        executable: {
          command: configured.command,
          args: configured.args,
          ...(configured.cwd ? { cwd: configured.cwd } : {}),
        },
        ...manifestPath,
      };
    }
    return { mode: 'url', url: configured.url, secret: configured.secret, ...manifestPath };
  }

  private registerInternal({
    manifest,
    placement,
    config,
    router,
    logger,
    allowPermissions,
    load,
    entry,
    source,
    remote = false,
    shellProblems: shellRequirementProblems = [],
  }: {
    manifest: PluginManifest;
    placement: Placement;
    config?: unknown;
    router: IRouter;
    logger: Logger;
    /** Operator allowlist for plugins without a shell. Undefined: the manifest is trusted. */
    allowPermissions?: string[];
    load?: () => Promise<PluginDefinition<any>>;
    entry?: string;
    source: string;
    /** No Kibana plugin shell: held to the naming and route rules. */
    remote?: boolean;
    /** What the shell needs (contract methods, events) and the manifest lacks. */
    shellProblems?: string[];
  }): RegisteredPlugin | undefined {
    // Nothing is registered before the manifest passed admission, so a bad manifest disables
    // only its own plugin and Kibana keeps booting.
    const admission = this.admission.check(manifest, { remote, label: source }, this.descriptor);
    for (const warning of admission.warnings) {
      this.logger.warn(`SDK plugin manifest from ${source}: ${warning}`);
    }
    const problems = [...admission.problems, ...shellRequirementProblems];
    if (!admission.routesRegistrable) {
      const id = typeof manifest?.id === 'string' ? manifest.id : undefined;
      const reasons = admission.negotiation.ok ? problems : admission.negotiation.reasons;
      this.refuse({ id, source, problems: reasons, hash: manifestHash(manifest) });
      // The declared routes still answer `503` with the reason (instead of 404), when they parse,
      // unless another plugin with that id holds them.
      if (id === undefined || !this.admission.has(id))
        registerPlaceholderRoutes(
          router,
          manifest,
          {
            code: 'incompatible',
            message: `plugin${id ? ` "${id}"` : ''} is disabled because Kibana refused its manifest`,
            statusCode: 503,
            details: { reason: admission.negotiation.ok ? 'invalid_manifest' : 'incompatible' },
          },
          { remote, logger: this.logger }
        );
      return undefined;
    }
    if (problems.length > 0) {
      this.logger.error(
        `SDK plugin "${manifest.id}" from ${source} is disabled, its manifest was refused: ` +
          problems.join('; ')
      );
    }
    if (this.registrations.has(manifest.id)) {
      this.logger.error(`SDK plugin "${manifest.id}" is already registered; ignoring ${source}`);
      return undefined;
    }
    if (placement.mode === 'in_process' && !load) {
      this.logger.error(`SDK plugin "${manifest.id}" has no loader, so it cannot run in_process`);
      return undefined;
    }

    const declared = manifest.permissions ?? [];
    const permissions = allowPermissions
      ? declared.filter((permission) => allowPermissions.includes(permission))
      : declared;
    const refused = declared.filter((permission) => !permissions.includes(permission));
    if (refused.length > 0) {
      this.logger.warn(
        `SDK plugin "${manifest.id}" declares permissions the operator did not allow ` +
          `(platformSdkHost.remotes[].allowPermissions): ${refused.join(', ')}; calls that need them are refused`
      );
    }

    const negotiation = admission.negotiation;
    const plugin = new RegisteredPlugin(
      manifest,
      placement,
      placement.mode === 'url' ? placement.secret : generateSecret(),
      config,
      logger,
      negotiation,
      permissions
    );
    plugin.stdoutCaptured = placement.mode === 'child_process';
    plugin.manifestSource = source;
    plugin.manifestHash = manifestHash(manifest);
    plugin.manifestProblems.push(...problems);
    if (!negotiation.ok && problems.length === 0) {
      // Logged once. The routes are still registered and answer 503 with the reason.
      this.logger.error(plugin.problem!.message);
    }
    this.registrations.set(manifest.id, { plugin, load, entry });
    this.statusSubscriptions.push(plugin.status$.subscribe(() => this.updateStatus()));
    if (problems.length === 0) {
      this.admission.claim(manifest);
      // Registration as data, at setup: saved object types, task definitions, EBT event types.
      // Done even when negotiation failed, so stored objects keep a known type.
      const failed = registerContributions(plugin, {
        core: this.coreSetup!,
        taskManager: this.taskManagerSetup,
        callbacks: this.callbacks,
        readyTimeoutMs: this.config.requestReadyTimeout.asMilliseconds(),
        maxScopeLifetimeMs: this.config.maxScopeLifetime.asMilliseconds(),
        unavailableRetryDelayMs: this.config.taskUnavailableRetryDelay.asMilliseconds(),
        incompatibleRetryDelayMs: this.config.taskIncompatibleRetryDelay.asMilliseconds(),
        logger: this.logger,
      });
      if (failed.length > 0) {
        plugin.manifestProblems.push(...failed);
        this.logger.error(
          `SDK plugin "${manifest.id}" from ${source} is disabled: ${failed.join('; ')}`
        );
      }
    }

    try {
      registerManifestRoutes(router, plugin, {
        callbacks: this.callbacks,
        getCoreStart: async () => (await this.getStartServices!())[0],
        requestReadyTimeoutMs: this.config.requestReadyTimeout.asMilliseconds(),
      });
    } catch (error) {
      plugin.manifestProblems.push(`cannot register its routes: ${error.message}`);
      this.logger.error(
        `SDK plugin "${manifest.id}" from ${source} is disabled: cannot register its routes: ${error.message}`
      );
    }
    const problem = plugin.problem;
    if (problem) plugin.setState('refused', problem.message, problemWithReasons(plugin, problem));
    this.logger.debug(
      `registered SDK plugin ${manifest.id}@${manifest.version} (${placement.mode}, ` +
        `${manifest.contributes.routes?.length ?? 0} routes, manifest ${plugin.manifestHash} from ${source})`
    );
    return plugin;
  }

  start(core: CoreStart, { licensing, taskManager }: StartDeps): PlatformSdkHostStart {
    this.setupDone = true;
    this.coreStart = core;
    this.licensing = licensing;
    this.taskManager = taskManager;

    const runnable = [...this.registrations.values()].filter((r) => !r.plugin.problem);
    // Backends exist right away so early requests wait for readiness instead of failing.
    const backends: PluginBackend[] = [];
    for (const registration of runnable) {
      const backend = this.createBackend(registration);
      if (backend) {
        registration.plugin.backend = backend;
        backends.push(backend);
      }
    }

    // Not awaited: plugins start in the background and never block Kibana's start.
    const needsApiServer = backends.some((backend) => backend.placement !== 'in_process');
    const apiReady = needsApiServer ? this.apiServer.start() : Promise.resolve();
    apiReady.then(
      () => {
        this.apiServerStarted = needsApiServer;
        for (const registration of runnable) {
          const backend = registration.plugin.backend;
          if (backend) this.startAfterDriftCheck(registration.plugin, backend, core);
        }
      },
      (error) => {
        const reason = `the platform SDK host API listener could not start: ${error.message}`;
        this.logger.error(reason);
        // Fail fast: requests get a 503 with the reason right away instead of waiting.
        for (const backend of backends) {
          if (backend.placement === 'in_process') backend.start();
          else backend.fail(reason);
        }
      }
    );

    if (licensing) {
      this.licenseSubscription = subscribeToLicenseChanges(
        licensing,
        () => [...this.registrations.values()].map((r) => r.plugin),
        this.callbacks,
        this.logger
      );
    }
    this.featureFlagSubscription = subscribeToFeatureFlagChanges(
      core.featureFlags,
      [...this.registrations.values()].map((r) => r.plugin),
      this.callbacks,
      this.logger
    );
    return {};
  }

  /**
   * Starts the backend once the plugin's saved object types match what the cluster stores
   * (`checkSavedObjectDrift`). Drift disables the plugin: its routes answer 503 from then on.
   */
  private startAfterDriftCheck(plugin: RegisteredPlugin, backend: PluginBackend, core: CoreStart) {
    const types = plugin.manifest.contributes.savedObjectTypes ?? [];
    if (types.length === 0) {
      backend.start();
      return;
    }
    checkSavedObjectDrift(types, core).then(
      ({ problems, warnings }) => {
        warnings.forEach((warning) => plugin.logger.warn(warning));
        if (problems.length === 0) {
          backend.start();
          return;
        }
        plugin.manifestProblems.push(...problems);
        this.logger.error(`SDK plugin "${plugin.id}" is disabled: ${problems.join('; ')}`);
        backend.fail('saved object mappings drifted');
        plugin.setState('refused', problems.join('; '), {
          code: 'incompatible',
          message: problems.join('; '),
          details: { reason: 'invalid_manifest' },
        });
      },
      (error) => {
        // Not a verdict on the manifest: start, and say the check did not run.
        plugin.logger.warn(`could not compare saved object mappings: ${error.message}`);
        backend.start();
      }
    );
  }

  private createBackend({ plugin, load, entry }: Registration): PluginBackend | undefined {
    const context: BackendContext = {
      pluginId: plugin.id,
      manifest: plugin.manifest,
      secret: plugin.secret,
      logger: plugin.logger,
      relog: (record) => plugin.relog(record),
      buildInitRequest: () => plugin.buildInitRequest(this.descriptor),
      openBackground: () => this.callbacks.openBackground(plugin),
      startupTimeoutMs: this.config.childProcess.startupTimeout.asMilliseconds(),
      manifestHash: plugin.manifestHash,
      manifestSource: plugin.manifestSource,
      incompatibleRetryIntervalMs: this.config.incompatibleRetryInterval.asMilliseconds(),
      onStateChange: (change) => plugin.onReadinessChange(change),
    };
    switch (plugin.placement.mode) {
      case 'in_process':
        return new InProcessBackend(context, this.dispatcher, load!);
      case 'child_process':
        if (!entry && !plugin.placement.executable) {
          this.logger.error(
            `SDK plugin "${plugin.id}" has no process entry; cannot use child_process`
          );
          return undefined;
        }
        return new ChildProcessBackend(context, {
          entry,
          executable: plugin.placement.executable,
          maxResponseBytes: this.config.maxPluginResponseBytes.getValueInBytes(),
          dist: this.dist,
          startupTimeoutMs: this.config.childProcess.startupTimeout.asMilliseconds(),
          maxRestarts: this.config.childProcess.maxRestarts,
          healthCheckIntervalMs: this.config.childProcess.healthCheckInterval.asMilliseconds(),
          maxOldSpaceSize: this.config.childProcess.maxOldSpaceSize,
        });
      case 'url':
        return new UrlBackend(context, plugin.placement.url, {
          reconnectIntervalMs: this.config.reconnectInterval.asMilliseconds(),
          maxResponseBytes: this.config.maxPluginResponseBytes.getValueInBytes(),
        });
    }
  }

  async stop() {
    this.statusSubscriptions.forEach((subscription) => subscription.unsubscribe());
    this.licenseSubscription?.unsubscribe();
    this.featureFlagSubscription?.unsubscribe();
    this.scopes.closeAll();
    // Backends run the plugins' stop callbacks, which may call the host: stop the listener last.
    await Promise.all(
      [...this.registrations.values()].map((r) => r.plugin.backend?.stop() ?? Promise.resolve())
    );
    await this.apiServer.stop();
  }
}

/** What the shell needs for its in-process consumers and the loaded manifest does not declare. */
function shellProblems(options: RegisterPluginOptions, manifest: PluginManifest): string[] {
  const contract = options.contract;
  if (!contract) return [];
  const methods = new Set((manifest?.contributes?.contractMethods ?? []).map((m) => m.name));
  const events = new Set((manifest?.contributes?.contractEvents ?? []).map((e) => e.name));
  const missing = [
    ...(contract.methods ?? []).filter((m) => !methods.has(m)).map((m) => `method "${m}"`),
    ...(contract.events ?? []).filter((e) => !events.has(e)).map((e) => `event "${e}"`),
  ];
  return missing.length > 0
    ? [
        `the Kibana shell forwards contract ${missing.join(', ')}, which the manifest does not ` +
          `declare (a plugin release must keep what its shell's consumers use)`,
      ]
    : [];
}

/** The refusal as the introspection route shows it: the logged reasons are included there. */
function problemWithReasons(plugin: RegisteredPlugin, problem: SdkErrorBody): SdkErrorBody {
  return plugin.manifestProblems.length > 0
    ? { ...problem, details: { ...problem.details, problems: plugin.manifestProblems } }
    : problem;
}
