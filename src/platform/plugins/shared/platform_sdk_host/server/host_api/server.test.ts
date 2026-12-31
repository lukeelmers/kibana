/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import Http from 'http';
import { coreMock, loggingSystemMock } from '@kbn/core/server/mocks';
import type { PluginManifest } from '@kbn/platform-sdk';
import { generateSecret } from '@kbn/platform-sdk-node';
import { servedModules } from '../__fixtures__/harness';
import { ScopeStore } from '../scopes';
import { HostApiDispatcher } from './dispatcher';
import { HOST_MODULES } from './modules';
import type { DispatchTarget } from './modules/types';
import { PluginQuotas } from './quota';
import { HostApiServer } from './server';

const manifest: PluginManifest = {
  id: 'p',
  version: '1.0.0',
  protocol: 1,
  needs: {},
  contributes: {},
};

/** R7: quotas are taken before the body is read, and 1 plugin's connections are capped. */
describe('HostApiServer limits', () => {
  const secret = generateSecret();
  const scopes = new ScopeStore();
  const target: DispatchTarget = {
    id: 'p',
    manifest,
    secret,
    relog: jest.fn(() => true),
    hasPermission: () => false,
    emitContractEvent: jest.fn(),
  };
  const dispatcher = new HostApiDispatcher({
    modules: HOST_MODULES,
    getTarget: (id) => (id === 'p' ? target : undefined),
    scopes,
    quotas: new PluginQuotas({ maxInFlight: 1, ratePerSecond: 1000, burst: 1000 }),
    services: {
      getTaskManager: () => undefined,
      coreStart: () => coreMock.createStart(),
      getLicensing: () => undefined,
      descriptor: { protocol: [1], modules: servedModules(), info: {} as any },
    },
  });
  const server = new HostApiServer(dispatcher, loggingSystemMock.createLogger(), {
    host: '127.0.0.1',
    port: 0,
    dev: false,
    maxConnectionsPerPlugin: 2,
  });
  const scope = scopes.openScope({
    pluginId: 'p',
    kind: 'background',
    lifetimeMs: 60_000,
    maxBodyBytes: 1024 * 1024,
  });
  const body = JSON.stringify({ records: [{ level: 'info', message: 'hi' }] });

  /** Starts a `logging_v1_write` call; the body is sent only when `finish` is called. */
  const startCall = (agent: Http.Agent) => {
    const url = new URL(`${server.url}/v1/logging@1/write`);
    let resolveResponse: (value: { status: number; json: any }) => void;
    const response = new Promise<{ status: number; json: any }>((resolve) => {
      resolveResponse = resolve;
    });
    const request = Http.request(
      url,
      {
        method: 'POST',
        agent,
        headers: {
          authorization: `Bearer ${secret}`,
          'kbn-sdk-scope': scope.token,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolveResponse({
            status: res.statusCode!,
            json: JSON.parse(Buffer.concat(chunks).toString() || '{}'),
          })
        );
      }
    );
    request.on('error', () => {});
    request.flushHeaders();
    return { response, finish: () => request.end(body) };
  };

  beforeAll(() => server.start());
  afterAll(() => server.stop());

  it('counts a call against the in-flight quota while its body is still being read', async () => {
    const agent = new Http.Agent({ keepAlive: false });
    const slow = startCall(agent);
    // Headers are authenticated and the quota is taken; the body has not arrived yet.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const second = startCall(agent);
    second.finish();
    expect(await second.response).toMatchObject({
      status: 429,
      json: { error: { code: 'rate_limited', message: expect.stringContaining('in flight') } },
    });
    slow.finish();
    expect((await slow.response).status).toBe(200);
    agent.destroy();
  });

  it("caps 1 plugin's connections", async () => {
    const agents = [1, 2, 3].map(() => new Http.Agent({ keepAlive: true, maxSockets: 1 }));
    // 2 kept-alive connections attributed to the plugin.
    for (const agent of agents.slice(0, 2)) {
      const call = startCall(agent);
      call.finish();
      expect((await call.response).status).toBe(200);
    }
    expect(server.connectionCounts()).toEqual({ p: 2 });
    const third = startCall(agents[2]);
    third.finish();
    expect(await third.response).toMatchObject({
      status: 429,
      json: { error: { code: 'rate_limited', message: expect.stringContaining('connections') } },
    });
    // Closing a connection frees a slot.
    agents[0].destroy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const fourth = startCall(new Http.Agent({ keepAlive: false }));
    fourth.finish();
    expect((await fourth.response).status).toBe(200);
    agents.forEach((agent) => agent.destroy());
  });
});
