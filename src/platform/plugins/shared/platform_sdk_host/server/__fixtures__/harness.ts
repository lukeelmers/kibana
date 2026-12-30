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
import { negotiate, type HostDescriptor, type PluginManifest } from '@kbn/platform-sdk';
import { generateSecret } from '@kbn/platform-sdk-node';
import { HostApiDispatcher } from '../host_api/dispatcher';
import { HostApiServer } from '../host_api/server';
import { RegisteredPlugin } from '../registered_plugin';
import { registerManifestRoutes } from '../routes';
import { ScopeStore } from '../scopes';
import type { Placement } from '../types';

export const testDescriptor: HostDescriptor = {
  protocol: [1],
  modules: { logging: [1], config: [1], 'http.routes': [1], elasticsearch: [1], licensing: [1], identity: [1] },
  info: { kibanaVersion: '9.4.0', buildFlavor: 'traditional', dev: true },
};

/** The host pieces wired together with Kibana mocks, without starting Kibana. */
export function createHarness() {
  const scopes = new ScopeStore();
  const coreStart = coreMock.createStart();
  const licensing = licensingMock.createStart();
  licensing.getLicense.mockResolvedValue(licenseMock.createLicense());
  const logger = loggingSystemMock.createLogger();
  const plugins = new Map<string, RegisteredPlugin>();
  const dispatcher = new HostApiDispatcher({
    getTarget: (id) => plugins.get(id),
    scopes,
    getCoreStart: () => coreStart,
    getLicensing: () => licensing,
    descriptor: testDescriptor,
  });
  const apiServer = new HostApiServer(dispatcher, logger, { host: '127.0.0.1', port: 0, dev: true });
  const router = httpServiceMock.createRouter();

  const register = (manifest: PluginManifest, placement: Placement = { mode: 'in_process' }) => {
    const plugin = new RegisteredPlugin(
      manifest,
      placement,
      generateSecret(),
      {},
      logger,
      negotiate(manifest, testDescriptor)
    );
    plugins.set(manifest.id, plugin);
    registerManifestRoutes(router, plugin, {
      scopes,
      getCoreStart: async () => coreStart,
      getLicensing: () => licensing,
      requestReadyTimeoutMs: 20_000,
    });
    return plugin;
  };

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

  return {
    scopes,
    coreStart,
    licensing,
    logger,
    dispatcher,
    apiServer,
    router,
    register,
    handlerFor,
    callRoute,
  };
}
