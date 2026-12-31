/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import {
  coreMock,
  httpServerMock,
  httpServiceMock,
  loggingSystemMock,
} from '@kbn/core/server/mocks';
import type { RequestHandler } from '@kbn/core/server';
import { licenseMock } from '@kbn/licensing-plugin/common/licensing.mock';
import { licensingMock } from '@kbn/licensing-plugin/server/mocks';
import {
  MODULE_CATALOG,
  negotiate,
  type HostDescriptor,
  type PluginManifest,
} from '@kbn/platform-sdk';
import { generateSecret, type PluginDefinition } from '@kbn/platform-sdk-node';
import type { BackendContext } from '../backends/types';
import { manifestHash } from '../manifest_source';
import { CallbackFactory } from '../callbacks';
import { HostApiDispatcher } from '../host_api/dispatcher';
import { HOST_MODULES } from '../host_api/modules';
import { HostApiServer } from '../host_api/server';
import { RegisteredPlugin } from '../registered_plugin';
import { registerManifestRoutes } from '../routes';
import { ScopeStore } from '../scopes';
import type { Placement } from '../types';

export const testDescriptor: HostDescriptor = {
  protocol: [1],
  modules: Object.fromEntries(
    MODULE_CATALOG.filter((entry) => entry.status === 'implemented').map((entry) => [
      entry.name,
      [...entry.versions],
    ])
  ),
  info: { kibanaVersion: '9.4.0', buildFlavor: 'traditional', dev: true, instanceId: 'test' },
};

/** The module versions this host build serves (the catalog's implemented modules). */
export const servedModules = () => ({ ...testDescriptor.modules });

export interface HarnessOptions {
  callbackTimeoutMs?: number;
  maxScopeLifetimeMs?: number;
  maxBodyBytes?: number;
}

/** The host pieces wired together with Kibana mocks, without starting Kibana. */
export function createHarness(options: HarnessOptions = {}) {
  const scopes = new ScopeStore();
  const coreStart = coreMock.createStart();
  const licensing = licensingMock.createStart();
  licensing.getLicense.mockResolvedValue(licenseMock.createLicense());
  const logger = loggingSystemMock.createLogger();
  const plugins = new Map<string, RegisteredPlugin>();
  const dispatcher = new HostApiDispatcher({
    modules: HOST_MODULES,
    getTarget: (id) => plugins.get(id),
    scopes,
    services: {
      getTaskManager: () => undefined,
      coreStart: () => coreStart,
      getLicensing: () => licensing,
      descriptor: testDescriptor,
    },
  });
  const apiServer = new HostApiServer(dispatcher, logger, {
    host: '127.0.0.1',
    port: 0,
    dev: true,
  });
  let apiServerStarted = false;
  const callbacks = new CallbackFactory({
    scopes,
    instanceId: 'kibana-instance-1',
    hostUrl: () => (apiServerStarted ? apiServer.url : 'in-process:'),
    getLicensing: () => licensing,
    locale: () => 'en',
    callbackTimeoutMs: options.callbackTimeoutMs ?? 30_000,
    maxScopeLifetimeMs: options.maxScopeLifetimeMs ?? 60_000,
    maxBodyBytes: options.maxBodyBytes ?? 1024 * 1024,
  });
  const router = httpServiceMock.createRouter();

  const register = (
    manifest: PluginManifest,
    placement: Placement = { mode: 'in_process' },
    secret = generateSecret()
  ) => {
    const plugin = new RegisteredPlugin(
      manifest,
      placement,
      secret,
      {},
      logger,
      negotiate(manifest, testDescriptor),
      manifest.permissions ?? []
    );
    plugin.manifestHash = manifestHash(manifest);
    plugins.set(manifest.id, plugin);
    registerManifestRoutes(router, plugin, {
      callbacks,
      getCoreStart: async () => coreStart,
      requestReadyTimeoutMs: 20_000,
    });
    return plugin;
  };

  /** The context a backend gets from the host plugin for `plugin`. */
  const backendContext = (plugin: RegisteredPlugin, startupTimeoutMs = 30_000): BackendContext => ({
    pluginId: plugin.id,
    manifest: plugin.manifest,
    secret: plugin.secret,
    logger: plugin.logger,
    relog: (record) => plugin.relog(record),
    buildInitRequest: () => plugin.buildInitRequest(testDescriptor),
    openBackground: () => callbacks.openBackground(plugin),
    startupTimeoutMs,
    manifestHash: plugin.manifestHash,
    manifestSource: 'test',
    incompatibleRetryIntervalMs: 200,
    onStateChange: (change) => plugin.onReadinessChange(change),
  });

  /** Finds the handler the host registered for `method path`. */
  const handlerFor = (method: 'get' | 'post', path: string) => {
    const call = router[method].mock.calls.find(([config]) => config.path === path);
    if (!call) throw new Error(`no ${method} route for ${path}`);
    return call[1] as RequestHandler<any, any, any>;
  };

  /** Calls a registered route the way Kibana's router would. */
  const callRoute = async (
    method: 'get' | 'post',
    path: string,
    request = httpServerMock.createKibanaRequest({ method, path })
  ) => {
    const response = httpServerMock.createResponseFactory();
    await handlerFor(method, path)({} as any, request, response);
    return response;
  };

  const startApiServer = async () => {
    await apiServer.start();
    apiServerStarted = true;
  };

  return {
    scopes,
    coreStart,
    licensing,
    logger,
    dispatcher,
    apiServer,
    startApiServer,
    callbacks,
    router,
    register,
    plugins: () => plugins.values(),
    backendContext,
    handlerFor,
    callRoute,
  };
}

export type Harness = ReturnType<typeof createHarness>;
export type { PluginDefinition };
