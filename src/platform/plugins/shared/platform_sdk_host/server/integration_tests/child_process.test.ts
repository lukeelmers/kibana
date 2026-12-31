/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { spawn } from 'child_process';
import Path from 'path';
import Readline from 'readline';
import { PROCESS_BOOTSTRAP_PATH, generateSecret } from '@kbn/platform-sdk-node';
import { httpServerMock } from '@kbn/core/server/mocks';
import { createHarness, testDescriptor } from '../__fixtures__/harness';
import { testPluginManifest } from '../__fixtures__/test_plugin';
import { ChildProcessBackend } from './child_process';

// Spawning a TypeScript entry compiles it on the fly; allow time for that.
jest.setTimeout(120_000);

const ENTRY = Path.resolve(__dirname, '../__fixtures__/test_plugin_entry.ts');

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(condition: () => boolean, timeoutMs = 10_000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('child_process backend with a real spawned plugin', () => {
  const harness = createHarness();
  let backend: ChildProcessBackend;

  beforeAll(async () => {
    await harness.apiServer.start();
    const plugin = harness.register(testPluginManifest, { mode: 'child_process' });
    backend = new ChildProcessBackend(
      plugin.backendContext(testDescriptor, () => harness.apiServer.url),
      {
        entry: ENTRY,
        hostUrl: () => harness.apiServer.url,
        startupTimeoutMs: 60_000,
        maxRestarts: 3,
      }
    );
    plugin.backend = backend;
    backend.start();
    await backend.whenReady(90_000);
  });

  afterAll(async () => {
    await backend.stop();
    await harness.apiServer.stop();
  });

  it('runs the plugin in a separate OS process', async () => {
    const response = await harness.callRoute('get', '/api/sdk_test_fixture/pid');
    const { pid } = (response.custom.mock.calls[0][0] as any).body as { pid: number };
    expect(pid).toBe(backend.pid);
    expect(pid).not.toBe(process.pid);
  });

  it('re-logs the child stdout log records through the Kibana logger', () => {
    expect(harness.logger.info).toHaveBeenCalledWith('fixture setup', undefined);
  });

  it('serves host calls over the host API with the scope token', async () => {
    jest.mocked(harness.coreStart.security.authc.getCurrentUser).mockReturnValue({
      username: 'elastic',
      roles: ['superuser'],
      enabled: true,
      authentication_realm: { name: 'r', type: 'r' },
      lookup_realm: { name: 'r', type: 'r' },
      authentication_provider: { name: 'basic', type: 'basic' },
      authentication_type: 'realm',
      elastic_cloud_user: false,
    } as any);
    const response = await harness.callRoute('get', '/api/sdk_test_fixture/whoami');
    expect(response.custom.mock.calls[0][0]).toMatchObject({
      statusCode: 200,
      body: { user: { username: 'elastic', roles: ['superuser'] } },
    });
    expect(harness.scopes.size).toBe(0);
  });

  it('passes JSON bodies through and answers with the plugin response', async () => {
    const request = httpServerMock.createKibanaRequest({
      method: 'post',
      path: '/api/sdk_test_fixture/echo',
      body: { a: [1, 2, 3] },
    });
    const response = await harness.callRoute('post', '/api/sdk_test_fixture/echo', request);
    expect((response.custom.mock.calls[0][0] as any).body.body).toEqual({ a: [1, 2, 3] });
  });

  it('restarts the process after a crash and serves again', async () => {
    const firstPid = backend.pid!;
    const crash = await harness.callRoute('post', '/api/sdk_test_fixture/crash');
    expect(crash.custom.mock.calls[0][0].statusCode).toBe(202);

    await waitFor(() => !isAlive(firstPid));
    await waitFor(() => backend.pid !== undefined && backend.pid !== firstPid, 30_000);
    await backend.whenReady(90_000);

    const response = await harness.callRoute('get', '/api/sdk_test_fixture/pid');
    const { pid } = (response.custom.mock.calls[0][0] as any).body as { pid: number };
    expect(pid).toBe(backend.pid);
    expect(pid).not.toBe(firstPid);
    expect(harness.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/^plugin process exited \(pid \d+, code 1, signal null\); restarting in 500 ms$/)
    );
  });

  it('stops the process when the host stops, leaving no orphan', async () => {
    const pid = backend.pid!;
    await backend.stop();
    expect(isAlive(pid)).toBe(false);
    expect(backend.pid).toBeUndefined();
    const response = await harness.callRoute('get', '/api/sdk_test_fixture/pid');
    expect(response.customError.mock.calls[0][0]).toMatchObject({
      statusCode: 503,
      body: { attributes: { code: 'unavailable' } },
    });
  });
});

describe('plugin process without its parent', () => {
  it('exits when its stdin closes, which is what happens when Kibana dies', async () => {
    const child = spawn(process.execPath, [PROCESS_BOOTSTRAP_PATH, ENTRY], {
      env: { ...process.env, KBN_SDK_SECRET: generateSecret(), KBN_SDK_PARENT_WATCH: 'stdin' },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    await new Promise<void>((resolve) =>
      Readline.createInterface({ input: child.stdout! }).on('line', (line) => {
        if (line.includes('"type":"ready"')) resolve();
      })
    );
    expect(isAlive(child.pid!)).toBe(true);
    const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
    child.stdin!.end();
    expect(await exited).toBe(0);
    expect(isAlive(child.pid!)).toBe(false);
  });
});
