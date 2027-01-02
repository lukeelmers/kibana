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
import { Admission, isOwnedPath, routeKey, type ManifestTrust } from './admission';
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
import { registerManifestRoutes, registerPlaceholderRoute } from './routes';
import { RouteTable } from './route_table';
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

/** Routes to register at start: a registered plugin's, or 503 placeholders of a refused manifest. */
type PendingRoutes =
  | { kind: 'plugin'; trust: ManifestTrust['kind']; plugin: RegisteredPlugin; router: IRouter }
  | {
      kind: 'placeholder';
      trust: ManifestTrust['kind'];
      owner: string;
      router: IRouter;
      routes: Array<{ method: string; path: string }>;
      error: SdkErrorBody;
    };

const ROUTE_METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/**
 * Order in which routes claim paths at start: manifests bundled with Kibana first, then
 * separately shipped releases, then remotes; within each, running plugins before placeholders. So an
 * untrusted manifest never takes a path from a more trusted one, whatever the registration order.
 */
const CLAIM_ORDER: Record<ManifestTrust['kind'], number> = { bundled: 0, release: 2, remote: 4 };
const claimOrder = (entry: PendingRoutes) =>
  CLAIM_ORDER[entry.trust] + (entry.kind === 'placeholder' ? 1 : 0);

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
  /** Manifests Kibana refused: nothing of them is registered except 503 placeholder routes. */
  private readonly refusedManifests: RefusedManifest[] = [];
  /**
   * Routes are registered at start, when every plugin has set up: then the routes Kibana shells
   * registered themselves are known, and no SDK route can make hapi throw at HTTP start.
   */
  private readonly pendingRoutes: PendingRoutes[] = [];
  /** Routers whose existing routes an SDK route must not collide with, and who owns them. */
  private readonly knownRouters = new Map<IRouter, string>();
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
        {
          maxInFlight: this.config.hostApi.perPlugin.maxInFlight,
          ratePerSecond: this.config.hostApi.perPlugin.ratePerSecond,
          burst: this.config.hostApi.perPlugin.burst,
        },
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
      maxConnectionsPerPlugin: this.config.hostApi.perPlugin.maxConnections,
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
    this.knownRouters.set(this.hostRouter, 'platformSdkHost');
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
      manifest,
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
      source: remote.manifestPath,
      trust: { kind: 'remote', allowPermissions: remote.allowPermissions },
    });
  }

  private register(options: RegisterPluginOptions): PlatformSdkPluginHandle {
    if (this.setupDone) {
      throw new Error(`platformSdkHost.registerPlugin(${options.id}) must be called during setup`);
    }
    this.knownRouters.set(options.router, `Kibana plugin "${options.id}"`);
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
        trust: loaded.trust,
        shellProblems: shellProblems(options, loaded.manifest as PluginManifest),
      });
    }
    if (plugin) plugin.contractShell = options.contract;
    const refusal = () =>
      this.refusedManifests.find((refused) => refused.id === options.id)?.error ?? {
        code: 'incompatible',
        message: `plugin "${options.id}" is disabled because Kibana refused its manifest`,
        statusCode: 503,
        details: { reason: 'invalid_manifest' },
      };
    return {
      status$: plugin
        ? plugin.status$.asObservable()
        : of({
            level: ServiceStatusLevels.degraded,
            summary: `SDK plugin "${options.id}" was refused at setup (see the error logged)`,
          }),
      invoke: async (method, args, invokeOptions = {}) => {
        if (!plugin) {
          const error = refusal();
          throw toBoom(new PlatformSdkError(error.code, error.message, { details: error.details }));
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
   * The manifest Kibana registers for a plugin with a shell, and how far it is trusted:
   * - a `url` or `command` placement with `manifestPath` runs a separately shipped release, so
   *   its manifest file is read (at start, synchronously: registration happens now) and admitted
   *   as untrusted input, with the bundled manifest as the reviewed baseline;
   * - otherwise the process runs the artifact bundled with this Kibana build, whose manifest was
   *   reviewed in Kibana's repository.
   * A manifest file that cannot be read refuses the plugin; the bundled manifest's routes then
   * answer `503` instead of 404.
   */
  private loadManifest(
    options: RegisterPluginOptions,
    placement: Placement
  ): { manifest: unknown; source: string; trust: ManifestTrust } | undefined {
    const release =
      placement.mode === 'url' || (placement.mode === 'child_process' && placement.executable)
        ? placement
        : undefined;
    let bundled: unknown = options.bundled.manifest;
    let bundledProblem: string | undefined;
    if (options.bundled.manifestPath !== undefined) {
      try {
        bundled = readManifestFile(options.bundled.manifestPath);
      } catch (error) {
        bundled = undefined;
        bundledProblem = `cannot read the bundled manifest: ${error.message}`;
      }
    }
    const baseline =
      (bundled as PluginManifest)?.id === options.id ? (bundled as PluginManifest) : undefined;
    const refuse = (source: string, problems: string[]) => {
      this.refuse({ id: options.id, source, problems });
      // The routes users know are the bundled manifest's: they answer 503 instead of 404.
      this.planPlaceholders(
        options.id,
        options.router,
        baseline,
        { kind: 'bundled' },
        this.refusalError(options.id, 'invalid_manifest')
      );
      return undefined;
    };

    if (release?.manifestPath !== undefined) {
      let manifest: unknown;
      try {
        manifest = readManifestFile(release.manifestPath);
      } catch (error) {
        return refuse(release.manifestPath, [`cannot read: ${error.message}`]);
      }
      if ((manifest as PluginManifest)?.id !== options.id) {
        return refuse(release.manifestPath, [
          `the manifest is for plugin "${(manifest as PluginManifest)?.id}"`,
        ]);
      }
      return {
        manifest,
        source: release.manifestPath,
        trust: {
          kind: 'release',
          baseline,
          ...(release.allowPermissions ? { allowPermissions: release.allowPermissions } : {}),
        },
      };
    }
    const source = options.bundled.manifestPath ?? 'registerPlugin (bundled manifest)';
    if (bundledProblem) return refuse(source, [bundledProblem]);
    if ((bundled as PluginManifest)?.id !== options.id) {
      return refuse(source, [`the manifest is for plugin "${(bundled as PluginManifest)?.id}"`]);
    }
    return { manifest: bundled, source, trust: { kind: 'bundled' } };
  }

  /** The `503 incompatible` a refused plugin's routes and contract calls answer. */
  private refusalError(id: string | undefined, reason: 'invalid_manifest' | 'incompatible') {
    return {
      code: 'incompatible' as const,
      message: `plugin${id ? ` "${id}"` : ''} is disabled because Kibana refused its manifest`,
      statusCode: 503,
      details: { reason },
    };
  }

  /**
   * Plans `503` placeholder routes for a refused manifest, registered at start where they collide
   * with nothing. Only routes with a known method and a path, and for untrusted manifests only
   * under the plugin's own paths (`/api/<id>`, `/internal/<id>`), plus where the bundled manifest
   * has routes.
   */
  private planPlaceholders(
    id: string | undefined,
    router: IRouter,
    manifest: unknown,
    trust: ManifestTrust,
    error: SdkErrorBody
  ) {
    const declared = (manifest as { contributes?: { routes?: unknown } } | undefined)?.contributes
      ?.routes;
    const baseline = trust.kind === 'release' ? trust.baseline : undefined;
    const candidates = [
      ...(Array.isArray(declared) ? declared : []),
      ...(baseline?.contributes.routes ?? []),
    ] as Array<Record<string, unknown>>;
    const reviewed = new Set((baseline?.contributes.routes ?? []).map(routeKey));
    const routes = new Map<string, { method: string; path: string }>();
    for (const route of candidates) {
      const { method, path } = route ?? {};
      if (
        typeof method !== 'string' ||
        !ROUTE_METHODS.includes(method) ||
        typeof path !== 'string' ||
        !path.startsWith('/')
      ) {
        continue;
      }
      const key = routeKey({ method, path });
      const allowed = trust.kind === 'bundled' || isOwnedPath(id, path) || reviewed.has(key);
      if (allowed) routes.set(key, { method, path });
    }
    if (routes.size > 0) {
      this.pendingRoutes.push({
        kind: 'placeholder',
        trust: trust.kind,
        owner: `refused SDK plugin "${id ?? 'unknown'}"`,
        router,
        routes: [...routes.values()],
        error,
      });
    }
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
      ...this.refusedManifests.map((r) => `${r.id ?? 'a manifest without an id'}: refused`),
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
    const manifestPath = {
      ...(configured.manifestPath ? { manifestPath: configured.manifestPath } : {}),
      ...(configured.allowPermissions ? { allowPermissions: configured.allowPermissions } : {}),
    };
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
    load,
    entry,
    source,
    trust,
    shellProblems: shellRequirementProblems = [],
  }: {
    manifest: unknown;
    placement: Placement;
    config?: unknown;
    router: IRouter;
    logger: Logger;
    load?: () => Promise<PluginDefinition<any>>;
    entry?: string;
    source: string;
    trust: ManifestTrust;
    /** What the shell needs (contract methods, events) and the manifest lacks. */
    shellProblems?: string[];
  }): RegisteredPlugin | undefined {
    // Nothing is registered before the manifest passed admission, so a bad manifest disables
    // only its own plugin and Kibana keeps booting.
    const admission = this.admission.check(manifest, { trust, label: source }, this.descriptor);
    for (const warning of admission.warnings) {
      this.logger.warn(`SDK plugin manifest from ${source}: ${warning}`);
    }
    const candidate = manifest as PluginManifest;
    const id = typeof candidate?.id === 'string' ? candidate.id : undefined;
    const problems = [...admission.problems, ...shellRequirementProblems];
    if (!admission.ok || problems.length > 0) {
      // Refused for any reason: no saved object types, tasks, EBT event types or routes. Only
      // placeholders answer `503` with the reason, where they collide with nothing.
      const negotiated = admission.negotiation.ok;
      const reason = negotiated ? 'invalid_manifest' : 'incompatible';
      this.refuse({
        id,
        source,
        problems: [...(negotiated ? [] : admission.negotiation.reasons), ...problems],
        hash: manifestHash(manifest),
        reason,
        error: negotiated
          ? this.refusalError(id, reason)
          : {
              ...this.refusalError(id, reason),
              details: {
                reason,
                missingModules: admission.negotiation.missingModules,
                unsupportedVersions: admission.negotiation.unsupportedVersions,
                ...(admission.negotiation.protocolMismatch
                  ? { protocolMismatch: admission.negotiation.protocolMismatch }
                  : {}),
              },
            },
      });
      const refusal = this.refusedManifests[this.refusedManifests.length - 1];
      if (id === undefined || !this.admission.has(id)) {
        this.planPlaceholders(id, router, manifest, trust, refusal.error!);
      }
      return undefined;
    }
    const m = candidate;
    if (this.registrations.has(m.id)) {
      this.logger.error(`SDK plugin "${m.id}" is already registered; ignoring ${source}`);
      return undefined;
    }
    if (placement.mode === 'in_process' && !load) {
      this.logger.error(`SDK plugin "${m.id}" has no loader, so it cannot run in_process`);
      return undefined;
    }

    const plugin = new RegisteredPlugin(
      m,
      placement,
      placement.mode === 'url' ? placement.secret : generateSecret(),
      config,
      logger,
      admission.negotiation,
      m.permissions ?? []
    );
    plugin.stdoutCaptured = placement.mode === 'child_process';
    plugin.manifestSource = source;
    plugin.manifestHash = manifestHash(m);
    this.registrations.set(m.id, { plugin, load, entry });
    this.statusSubscriptions.push(plugin.status$.subscribe(() => this.updateStatus()));
    this.admission.claim(m);
    // Registration as data, at setup: saved object types, task definitions, EBT event types.
    const failed = registerContributions(plugin, {
      core: this.coreSetup!,
      taskManager: this.taskManagerSetup,
      callbacks: this.callbacks,
      readyTimeoutMs: this.config.requestReadyTimeout.asMilliseconds(),
      maxScopeLifetimeMs: this.config.maxScopeLifetime.asMilliseconds(),
      unavailableRetryDelayMs: this.config.taskUnavailableRetryDelay.asMilliseconds(),
      incompatibleRetryDelayMs: this.config.taskIncompatibleRetryDelay.asMilliseconds(),
      connectRefusalRetryDelayMs: this.config.incompatibleRetryInterval.asMilliseconds(),
      logger: this.logger,
    });
    if (failed.length > 0) {
      plugin.manifestProblems.push(...failed);
      this.logger.error(`SDK plugin "${m.id}" from ${source} is disabled: ${failed.join('; ')}`);
      plugin.setState(
        'refused',
        plugin.problem!.message,
        problemWithReasons(plugin, plugin.problem!)
      );
    }
    // Routes are registered at start (`registerRoutes`).
    this.pendingRoutes.push({ kind: 'plugin', trust: trust.kind, plugin, router });
    this.logger.debug(
      `registered SDK plugin ${m.id}@${m.version} (${placement.mode}, ` +
        `${m.contributes.routes?.length ?? 0} routes, manifest ${plugin.manifestHash} from ${source})`
    );
    return plugin;
  }

  /**
   * Registers every SDK route on its router, once every plugin has set up and before Kibana's HTTP
   * server starts (core starts plugins first). Each route is first claimed in a `RouteTable`, which
   * asks hapi whether it would accept it next to the routes the host and the shells registered and
   * the SDK routes before it. A registered plugin with a route hapi would refuse is refused itself
   * (its other routes answer 503); a placeholder that would collide is skipped and logged. So no SDK
   * route can stop Kibana from booting. Routes claim in `CLAIM_ORDER`: a remote never takes a path
   * of a bundled plugin, and a refused manifest's placeholders never take a path a running plugin of
   * the same or a lower trust level needs.
   */
  private registerRoutes() {
    const table = new RouteTable();
    for (const [router, owner] of this.knownRouters) table.seed(router, owner);
    const pending = [...this.pendingRoutes].sort((a, b) => claimOrder(a) - claimOrder(b));
    for (const entry of pending) {
      if (entry.kind === 'placeholder') {
        for (const route of entry.routes) {
          const conflict = table.claim(route.method, route.path, entry.owner);
          if (conflict) {
            this.logger.warn(
              `${entry.owner}: ${routeKey(route)} does not answer 503, it ${conflict}`
            );
            continue;
          }
          registerPlaceholderRoute(entry.router, route, entry.error, this.logger);
        }
        continue;
      }
      const { plugin, router } = entry;
      const routes = plugin.manifest.contributes.routes ?? [];
      const owner = `SDK plugin "${plugin.id}"`;
      const claimed: typeof routes = [];
      const conflicts: string[] = [];
      for (const route of routes) {
        const conflict = table.claim(route.method, route.path, owner);
        if (conflict) conflicts.push(`${routeKey(route)} ${conflict}`);
        else claimed.push(route);
      }
      if (conflicts.length === 0) {
        try {
          registerManifestRoutes(router, plugin, {
            callbacks: this.callbacks,
            getCoreStart: async () => (await this.getStartServices!())[0],
            requestReadyTimeoutMs: this.config.requestReadyTimeout.asMilliseconds(),
          });
          continue;
        } catch (error) {
          conflicts.push(`cannot register its routes: ${error.message}`);
        }
      }
      plugin.manifestProblems.push(`route conflicts: ${conflicts.join('; ')}`);
      this.logger.error(
        `SDK plugin "${plugin.id}" from ${plugin.manifestSource} is disabled: ` +
          `route conflicts: ${conflicts.join('; ')}`
      );
      const problem = plugin.problem!;
      plugin.setState('refused', problem.message, problemWithReasons(plugin, problem));
      for (const route of claimed) {
        registerPlaceholderRoute(router, route, problem, this.logger);
      }
    }
    this.pendingRoutes.length = 0;
  }

  start(core: CoreStart, { licensing, taskManager }: StartDeps): PlatformSdkHostStart {
    this.setupDone = true;
    this.coreStart = core;
    this.licensing = licensing;
    this.taskManager = taskManager;
    this.registerRoutes();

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
          probeIntervalMs: this.config.urlProbeInterval.asMilliseconds(),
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
