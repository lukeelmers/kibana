/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { spawn, type ChildProcess } from 'child_process';
import { once } from 'events';
import Path from 'path';
import Readline from 'readline';
import { PROCESS_BOOTSTRAP_PATH, generateSecret } from '@kbn/platform-sdk-node';
import { httpServerMock } from '@kbn/core/server/mocks';
import { createHarness, testDescriptor } from '../__fixtures__/harness';
import { testPluginManifest } from '../__fixtures__/test_plugin';
import { ChildProcessBackend } from '../backends/child_process';
import { UrlBackend } from '../backends/url';

// Spawning a TypeScript entry compiles it on the fly; allow time for that.
const STARTUP_TIMEOUT_MS = 90_000;
jest.setTimeout(180_000);

const ENTRY = Path.resolve(__dirname, '../__fixtures__/test_plugin_entry.ts');

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Resolves when the process with `pid` has exited (polls; the backend owns the ChildProcess). */
async function exitOf(pid: number, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid)) {
    if (Date.now() > deadline) throw new Error(`process ${pid} did not exit in time`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Spawns the fixture entry on its own, as an operator would run a `url` placed plugin. */
async function spawnStandalone(env: Record<string, string>) {
  const child = spawn(process.execPath, [PROCESS_BOOTSTRAP_PATH, ENTRY], {
    env: { PATH: process.env.PATH, ...env },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const ready = await new Promise<{ port: number }>((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`plugin exited early with ${code}`)));
    Readline.createInterface({ input: child.stdout! }).on('line', (line) => {
      if (line.includes('"type":"ready"')) resolve(JSON.parse(line));
    });
  });
  return { child, port: ready.port };
}

async function stopChild(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  await exited;
}

describe('child_process backend with a real spawned plugin', () => {
  const harness = createHarness();
  let backend: ChildProcessBackend;

  beforeAll(async () => {
    await harness.startApiServer();
    const plugin = harness.register(testPluginManifest, { mode: 'child_process' });
    backend = new ChildProcessBackend(harness.backendContext(plugin, STARTUP_TIMEOUT_MS), {
      entry: ENTRY,
      dist: false,
      startupTimeoutMs: STARTUP_TIMEOUT_MS,
      maxRestarts: 3,
      healthCheckIntervalMs: 0,
    });
    plugin.backend = backend;
    backend.start();
    await backend.whenReady(STARTUP_TIMEOUT_MS);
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

  it('re-logs the child log records through the Kibana logger', () => {
    // The plugin's own timestamp is kept in the meta (Kibana stamps the line when it relogs it).
    expect(harness.logger.info).toHaveBeenCalledWith('fixture setup', {
      platform_sdk: { timestamp: expect.any(String) },
    });
  });

  it('serves host calls over the host API with the secret and scope token', async () => {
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

  it('passes JSON bodies, the principal and the locale through', async () => {
    const request = httpServerMock.createKibanaRequest({
      method: 'post',
      path: '/api/sdk_test_fixture/echo',
      body: { a: [1, 2, 3] },
    });
    const response = await harness.callRoute('post', '/api/sdk_test_fixture/echo', request);
    expect((response.custom.mock.calls[0][0] as any).body).toMatchObject({
      body: { a: [1, 2, 3] },
      locale: 'en',
      kind: 'request',
    });
  });

  it('answers the plugin validation 400 like the original route', async () => {
    const request = httpServerMock.createKibanaRequest({
      method: 'post',
      path: '/api/sdk_test_fixture/validated',
      body: {},
    });
    const response = await harness.callRoute('post', '/api/sdk_test_fixture/validated', request);
    expect(response.customError).toHaveBeenCalledWith({
      statusCode: 400,
      body: { message: '[n]: expected value of type [number]' },
      headers: {},
    });
  });

  it('refuses asInternalUser over the wire when the permission is not declared', async () => {
    await expect(harness.callRoute('get', '/api/sdk_test_fixture/internal')).rejects.toMatchObject({
      message: expect.stringContaining('does not have the "elasticsearch.internalUser" permission'),
    });
  });

  it('restarts the process after a crash and serves again', async () => {
    const firstPid = backend.pid!;
    const crash = await harness.callRoute('post', '/api/sdk_test_fixture/crash');
    expect(crash.custom.mock.calls[0][0].statusCode).toBe(202);

    await exitOf(firstPid);
    // Fail fast: once the plugin was ready, a lost plugin answers unavailable at once instead of
    // making callers wait through the restart.
    const started = Date.now();
    await expect(backend.whenReady(STARTUP_TIMEOUT_MS)).rejects.toMatchObject({
      code: 'unavailable',
      message: expect.stringContaining('reconnecting'),
    });
    expect(Date.now() - started).toBeLessThan(100);
    const response503 = await harness.callRoute('get', '/api/sdk_test_fixture/pid');
    expect(response503.customError.mock.calls[0][0]).toMatchObject({
      statusCode: 503,
      headers: { 'retry-after': '1' },
    });
    while (!backend.isReady) {
      if (Date.now() - started > STARTUP_TIMEOUT_MS) throw new Error('no restart');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    const response = await harness.callRoute('get', '/api/sdk_test_fixture/pid');
    const { pid } = (response.custom.mock.calls[0][0] as any).body as { pid: number };
    expect(pid).toBe(backend.pid);
    expect(pid).not.toBe(firstPid);
    expect(harness.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /^plugin process exited \(pid \d+, code 1, signal null\); restarting in \d+ ms$/
      )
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

describe('url backend with a plugin process the host did not start', () => {
  it('serves through a host restart while the plugin keeps running', async () => {
    const secret = generateSecret();
    const { child, port } = await spawnStandalone({
      KBN_SDK_SECRET: secret,
      KBN_SDK_LISTEN_HOST: '127.0.0.1',
      KBN_SDK_LISTEN_PORT: '0',
    });
    try {
      const url = `http://127.0.0.1:${port}`;
      for (const round of [1, 2]) {
        // A fresh host each round: new scopes, new listener port, same plugin process.
        const harness = createHarness();
        await harness.startApiServer();
        const plugin = harness.register(testPluginManifest, { mode: 'url', url, secret }, secret);
        const backend = new UrlBackend(harness.backendContext(plugin), url);
        plugin.backend = backend;
        backend.start();
        await backend.whenReady(STARTUP_TIMEOUT_MS);
        const response = await harness.callRoute('get', '/api/sdk_test_fixture/pid');
        expect((response.custom.mock.calls[0][0] as any).body).toEqual({ pid: child.pid });
        await backend.stop();
        await harness.apiServer.stop();
        expect(child.exitCode).toBeNull();
        expect(round).toBeGreaterThan(0);
      }
    } finally {
      await stopChild(child);
    }
  });

  it('refuses a process of another release with 503 incompatible, then recovers when the matching one is deployed', async () => {
    const secret = generateSecret();
    const env = { KBN_SDK_SECRET: secret, KBN_SDK_LISTEN_HOST: '127.0.0.1' };
    // Another release of the plugin listens where Kibana expects the artifact it loaded.
    const older = await spawnStandalone({
      ...env,
      KBN_SDK_LISTEN_PORT: '0',
      SDK_TEST_PLUGIN_VERSION: '0.9.0',
    });
    const url = `http://127.0.0.1:${older.port}`;
    const harness = createHarness();
    await harness.startApiServer();
    const plugin = harness.register(testPluginManifest, { mode: 'url', url, secret }, secret);
    const backend = new UrlBackend(harness.backendContext(plugin), url);
    plugin.backend = backend;
    let current = older.child;
    try {
      backend.start();
      await expect(backend.whenReady(STARTUP_TIMEOUT_MS)).rejects.toMatchObject({
        code: 'incompatible',
        message: expect.stringContaining('sdkTestFixture@0.9.0'),
        details: expect.objectContaining({ reason: 'manifest_mismatch' }),
      });
      expect(plugin.state).toMatchObject({ state: 'incompatible' });
      // Routes answer 503 incompatible with the reason, and no retry-after (it is not transient).
      const refused = await harness.callRoute('get', '/api/sdk_test_fixture/pid');
      expect(refused.customError).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 503,
          body: expect.objectContaining({
            attributes: expect.objectContaining({ code: 'incompatible' }),
          }),
        })
      );
      expect(refused.customError.mock.calls[0][0].headers).toBeUndefined();

      // Deploy the matching release on the same port: Kibana recovers without a restart.
      await stopChild(older.child);
      const matching = await spawnStandalone({ ...env, KBN_SDK_LISTEN_PORT: String(older.port) });
      current = matching.child;
      const deadline = Date.now() + 30_000;
      while (plugin.state.state !== 'ready' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(plugin.state).toMatchObject({ state: 'ready' });
      const served = await harness.callRoute('get', '/api/sdk_test_fixture/pid');
      expect(served.custom).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 200 }));
    } finally {
      await backend.stop();
      await harness.apiServer.stop();
      await stopChild(current);
    }
  });

  /**
   * R5: another release replaces the service behind a ready url plugin, and something else (a
   * second Kibana, the conformance kit) already initialized it. The runtime answers this Kibana
   * `unavailable` (it never called init there), which makes Kibana check the manifest first: the
   * first request after the swap already gets `incompatible`.
   */
  it('refuses a swapped process that another Kibana initialized, from the first request', async () => {
    const secret = generateSecret();
    const env = { KBN_SDK_SECRET: secret, KBN_SDK_LISTEN_HOST: '127.0.0.1' };
    const first = await spawnStandalone({ ...env, KBN_SDK_LISTEN_PORT: '0' });
    const url = `http://127.0.0.1:${first.port}`;
    const harness = createHarness();
    await harness.startApiServer();
    const plugin = harness.register(testPluginManifest, { mode: 'url', url, secret }, secret);
    const backend = new UrlBackend(harness.backendContext(plugin), url, {
      probeIntervalMs: 0,
    });
    plugin.backend = backend;
    let current = first.child;
    try {
      backend.start();
      await backend.whenReady(STARTUP_TIMEOUT_MS);
      // The swap: another release on the same port, initialized by another Kibana.
      await stopChild(first.child);
      const swapped = await spawnStandalone({
        ...env,
        KBN_SDK_LISTEN_PORT: String(first.port),
        SDK_TEST_PLUGIN_VERSION: '0.9.0',
      });
      current = swapped.child;
      const init = plugin.buildInitRequest({
        ...testDescriptor,
        info: { ...testDescriptor.info, instanceId: 'another-kibana' },
      });
      const initialized = await fetch(`${url}/v1/init`, {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify(init),
      });
      expect(initialized.status).toBe(200);

      const response = await harness.callRoute('get', '/api/sdk_test_fixture/pid');
      expect(response.customError).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 503,
          body: expect.objectContaining({
            attributes: expect.objectContaining({
              code: 'incompatible',
              details: expect.objectContaining({ reason: 'manifest_mismatch' }),
            }),
          }),
        })
      );
      expect(plugin.state).toMatchObject({ state: 'incompatible' });
    } finally {
      await backend.stop();
      await harness.apiServer.stop();
      await stopChild(current);
    }
  });

  it('finds a swapped process with the periodic manifest probe, without any request', async () => {
    const secret = generateSecret();
    const env = { KBN_SDK_SECRET: secret, KBN_SDK_LISTEN_HOST: '127.0.0.1' };
    const first = await spawnStandalone({ ...env, KBN_SDK_LISTEN_PORT: '0' });
    const url = `http://127.0.0.1:${first.port}`;
    const harness = createHarness();
    await harness.startApiServer();
    const plugin = harness.register(testPluginManifest, { mode: 'url', url, secret }, secret);
    const backend = new UrlBackend(harness.backendContext(plugin), url, {
      probeIntervalMs: 200,
    });
    plugin.backend = backend;
    let current = first.child;
    try {
      backend.start();
      await backend.whenReady(STARTUP_TIMEOUT_MS);
      await stopChild(first.child);
      const swapped = await spawnStandalone({
        ...env,
        KBN_SDK_LISTEN_PORT: String(first.port),
        SDK_TEST_PLUGIN_VERSION: '0.9.0',
      });
      current = swapped.child;
      const deadline = Date.now() + 30_000;
      while (plugin.state.state !== 'incompatible' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(plugin.state).toMatchObject({
        state: 'incompatible',
        message: expect.stringContaining('sdkTestFixture@0.9.0'),
      });
      // The message reaches end users and the status API: it names no file path (R9).
      expect(plugin.state.message).not.toContain('/');
    } finally {
      await backend.stop();
      await harness.apiServer.stop();
      await stopChild(current);
    }
  });

  it('refuses a host that presents the wrong secret', async () => {
    const { child, port } = await spawnStandalone({
      KBN_SDK_SECRET: generateSecret(),
      KBN_SDK_LISTEN_HOST: '127.0.0.1',
      KBN_SDK_LISTEN_PORT: '0',
    });
    try {
      const url = `http://127.0.0.1:${port}`;
      const response = await fetch(`${url}/v1/manifest`, {
        headers: { authorization: `Bearer ${generateSecret()}` },
      });
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ error: { code: 'unauthorized' } });
      // Health is the only unauthenticated operation.
      expect((await fetch(`${url}/v1/health`)).status).toBe(200);
    } finally {
      await stopChild(child);
    }
  });
});

describe('plugin process without its parent', () => {
  it('exits when its stdin closes, which is what happens when Kibana dies', async () => {
    const { child } = await spawnStandalone({
      KBN_SDK_SECRET: generateSecret(),
      KBN_SDK_PARENT_WATCH: 'stdin',
    });
    expect(isAlive(child.pid!)).toBe(true);
    const exited = once(child, 'exit');
    child.stdin!.end();
    const [code] = await exited;
    expect(code).toBe(0);
    expect(isAlive(child.pid!)).toBe(false);
  });
});

describe('child_process backend with an executable command', () => {
  it('runs any executable with the same handshake (here node itself, as a stand-in for a binary)', async () => {
    const harness = createHarness();
    await harness.startApiServer();
    const plugin = harness.register(testPluginManifest, { mode: 'child_process' });
    const backend = new ChildProcessBackend(harness.backendContext(plugin, STARTUP_TIMEOUT_MS), {
      executable: { command: process.execPath, args: [PROCESS_BOOTSTRAP_PATH, ENTRY] },
      dist: false,
      startupTimeoutMs: STARTUP_TIMEOUT_MS,
      maxRestarts: 0,
      healthCheckIntervalMs: 0,
    });
    plugin.backend = backend;
    try {
      backend.start();
      await backend.whenReady(STARTUP_TIMEOUT_MS);
      const response = await harness.callRoute('get', '/api/sdk_test_fixture/pid');
      expect((response.custom.mock.calls[0][0] as any).body.pid).toBe(backend.pid);
    } finally {
      await backend.stop();
      await harness.apiServer.stop();
    }
  });
});

/**
 * R8: an executable whose behavior a file decides: `incompatible` prints a readiness line for
 * another plugin id and waits, `crash` exits at once.
 */
const SCRIPTED_PLUGIN = `
const mode = require('fs').readFileSync(process.argv[1], 'utf8').trim();
if (mode === 'crash') process.exit(1);
process.stdout.write(JSON.stringify({ type: 'ready', pluginId: 'otherPlugin', protocol: 1, port: 1 }) + '\\n');
setInterval(() => {}, 1000);
`;

describe('child_process backend refusals (R8)', () => {
  const Fs = jest.requireActual('fs') as typeof import('fs');
  const Os = jest.requireActual('os') as typeof import('os');

  const start = (modeFile: string, maxRestarts: number) => {
    const harness = createHarness();
    const plugin = harness.register(testPluginManifest, { mode: 'child_process' });
    const backend = new ChildProcessBackend(harness.backendContext(plugin, 10_000), {
      executable: { command: process.execPath, args: ['-e', SCRIPTED_PLUGIN, modeFile] },
      dist: false,
      startupTimeoutMs: 10_000,
      maxRestarts,
      healthCheckIntervalMs: 0,
    });
    plugin.backend = backend;
    backend.start();
    return { plugin, backend };
  };

  const waitFor = async (condition: () => boolean, timeoutMs = 30_000) => {
    const deadline = Date.now() + timeoutMs;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error('condition not met in time');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  it('reports a crash loop after a refusal as a crash loop, and gives up at the restart cap', async () => {
    const modeFile = Path.join(Fs.mkdtempSync(Path.join(Os.tmpdir(), 'sdk-r8-')), 'mode');
    Fs.writeFileSync(modeFile, 'incompatible');
    const { plugin, backend } = start(modeFile, 2);
    try {
      await waitFor(() => plugin.state.state === 'incompatible');
      expect(plugin.state.lastError).toMatchObject({ code: 'incompatible' });
      // A new release that crashes replaces the old one: status must say crash, not incompatible.
      Fs.writeFileSync(modeFile, 'crash');
      await waitFor(() => plugin.state.state === 'failed');
      expect(plugin.state.message).toMatch(/^crash loop: gave up after 2 restarts/);
      expect(plugin.state.lastError).toMatchObject({ code: 'unavailable' });
      expect(plugin.state.lastError!.message).not.toContain('readiness line');
    } finally {
      await backend.stop();
    }
  });

  it('backs off refused starts and gives up after maxRestarts of them', async () => {
    const modeFile = Path.join(Fs.mkdtempSync(Path.join(Os.tmpdir(), 'sdk-r8-')), 'mode');
    Fs.writeFileSync(modeFile, 'incompatible');
    const started = Date.now();
    const { plugin, backend } = start(modeFile, 2);
    try {
      await waitFor(() => /gave up after 2 refused starts/.test(plugin.state.message));
      expect(plugin.state.state).toBe('incompatible');
      // 3 starts with backoff 200 ms then 400 ms between them.
      expect(Date.now() - started).toBeGreaterThanOrEqual(600);
    } finally {
      await backend.stop();
    }
  });
});
