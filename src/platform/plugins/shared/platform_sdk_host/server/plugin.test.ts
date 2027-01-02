/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import Fs from 'fs';
import Os from 'os';
import Path from 'path';
import { Server } from '@hapi/hapi';
import type { IRouter } from '@kbn/core/server';
import { coreMock, loggingSystemMock } from '@kbn/core/server/mocks';
import type { PluginManifest } from '@kbn/platform-sdk';
import { taskManagerMock } from '@kbn/task-manager-plugin/server/mocks';
import { configSchema } from './config';
import { PlatformSdkHostPlugin } from './plugin';

jest.mock('./drift', () => ({
  checkSavedObjectDrift: jest.fn().mockResolvedValue({ problems: [], warnings: [] }),
}));

/**
 * A router that records routes the way Kibana's does: Kibana hands `getRoutes()` of every router
 * to hapi when its HTTP server starts.
 */
class RecordingRouter {
  public readonly routes: Array<{ method: string; path: string; handler: Function }> = [];
  public get = this.method('get');
  public post = this.method('post');
  public put = this.method('put');
  public patch = this.method('patch');
  public delete = this.method('delete');
  public versioned = {
    get: this.versionedMethod('get'),
    post: this.versionedMethod('post'),
    put: this.versionedMethod('put'),
    patch: this.versionedMethod('patch'),
    delete: this.versionedMethod('delete'),
  };

  getRoutes() {
    return [...this.routes];
  }

  paths() {
    return this.routes.map(({ method, path }) => `${method.toUpperCase()} ${path}`);
  }

  private method(method: string) {
    return (config: { path: string }, handler: Function) => {
      this.routes.push({ method, path: config.path, handler });
    };
  }

  private versionedMethod(method: string) {
    return ({ path }: { path: string }) => {
      this.routes.push({ method, path, handler: () => null });
      const versioned = { addVersion: () => versioned };
      return versioned;
    };
  }
}

/** What Kibana's HTTP server does at start: every route of every router goes to hapi. */
async function bootHttp(routers: RecordingRouter[]) {
  const server = new Server({ autoListen: false });
  for (const router of routers) {
    for (const route of router.getRoutes()) {
      server.route({ method: route.method as 'get', path: route.path, handler: () => null });
    }
  }
  await server.initialize();
  await server.stop();
}

const noAuthz = { authz: { enabled: false as const, reason: 'test' } };
const route = (id: string, method: 'get' | 'post', path: string) => ({
  id,
  method,
  path,
  security: noAuthz,
});

/** The manifest bundled with the `demo` shell: reviewed in Kibana's repository. */
const bundled: PluginManifest = {
  id: 'demo',
  version: '1.0.0',
  protocol: 1,
  needs: {
    'http.routes': '1.0',
    'savedObjects.types': '1.0',
    tasks: '1.0',
    telemetry: '1.0',
    elasticsearch: '1.0',
  },
  permissions: ['elasticsearch.internalUser'],
  contributes: {
    routes: [
      route('list', 'get', '/internal/demo_legacy/items'),
      route('run', 'post', '/api/demo/run'),
    ],
    savedObjectTypes: [
      { name: 'demo-item', namespaceType: 'single', mappings: { properties: {} } },
    ],
    tasks: [{ type: 'demo:sweep', title: 'Sweep' }],
    telemetryEvents: [{ eventType: 'demo_event', schema: {} }],
  },
};

describe('PlatformSdkHostPlugin admission at setup and route registration at start', () => {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'sdk-host-plugin-'));
  const releasePath = Path.join(dir, 'release.json');
  const writeRelease = (manifest: unknown) =>
    Fs.writeFileSync(releasePath, JSON.stringify(manifest, null, 2));
  let plugin: PlatformSdkHostPlugin | undefined;

  afterEach(async () => {
    // Let the host API listener and the backends finish starting before stopping them.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await plugin?.stop();
    plugin = undefined;
  });
  afterAll(() => Fs.rmSync(dir, { recursive: true, force: true }));

  /** Sets up the host with `config`, registers the `demo` shell, and starts. */
  const run = (
    config: Record<string, unknown>,
    { shellRoutes = [] as Array<[string, string]>, extraShells = [] as PluginManifest[] } = {}
  ) => {
    const initContext = coreMock.createPluginInitializerContext(configSchema.validate(config));
    const logger = loggingSystemMock.createLogger();
    initContext.logger.get = () => logger;
    plugin = new PlatformSdkHostPlugin(initContext);
    const core = coreMock.createSetup();
    const hostRouter = new RecordingRouter();
    core.http.createRouter.mockReturnValue(hostRouter as unknown as IRouter);
    const taskManager = taskManagerMock.createSetup();
    const setup = plugin.setup(core as any, { taskManager });

    const shellRouter = new RecordingRouter();
    // Routes the Kibana shell registers itself, besides the SDK's.
    for (const [method, path] of shellRoutes) {
      (shellRouter as any)[method]({ path }, () => null);
    }
    const handle = setup.registerPlugin({
      id: 'demo',
      router: shellRouter as unknown as IRouter,
      logger: loggingSystemMock.createLogger(),
      bundled: { manifest: bundled, load: async () => ({}) as any, entry: '/nowhere.js' },
    });
    const routers = [hostRouter, shellRouter];
    for (const extra of extraShells) {
      const router = new RecordingRouter();
      routers.push(router);
      setup.registerPlugin({
        id: extra.id,
        router: router as unknown as IRouter,
        logger: loggingSystemMock.createLogger(),
        bundled: { manifest: extra, load: async () => ({}) as any, entry: '/nowhere.js' },
      });
    }
    plugin.start(coreMock.createStart() as any, {});
    return { core, taskManager, hostRouter, shellRouter, routers, logger, handle };
  };

  const release = (overrides: Partial<PluginManifest>) => ({
    placement: {
      demo: {
        url: 'http://127.0.0.1:9',
        secret: 's'.repeat(43),
        manifestPath: releasePath,
      },
    },
    overrides,
  });

  const expectNothingRegistered = ({ core, taskManager }: ReturnType<typeof run>) => {
    expect(core.savedObjects.registerType).not.toHaveBeenCalled();
    expect(taskManager.registerTaskDefinitions).not.toHaveBeenCalled();
    expect(core.analytics.registerEventType).not.toHaveBeenCalled();
  };

  it('boots hapi like Kibana does, which throws on conflicting routes', async () => {
    const router = new RecordingRouter();
    router.get({ path: '/api/demo/{id}' }, () => null);
    router.get({ path: '/api/demo/{name}' }, () => null);
    await expect(bootHttp([router])).rejects.toThrow('conflicts with existing');
  });

  it('registers a release that keeps to the bundled manifest', async () => {
    writeRelease({ ...bundled, version: '1.1.0' });
    const started = run({ placement: release({}).placement });
    expect(started.core.savedObjects.registerType).toHaveBeenCalledTimes(1);
    expect(started.shellRouter.paths()).toEqual([
      'GET /internal/demo_legacy/items',
      'POST /api/demo/run',
    ]);
    await bootHttp(started.routers);
  });

  it('R1: an unknown need registers nothing, and hides none of the other problems', async () => {
    const fields = Object.fromEntries(
      Array.from({ length: 1600 }, (_, i) => [`f${i}`, { type: 'keyword' }])
    );
    writeRelease({
      ...bundled,
      needs: { ...bundled.needs, futureModule: '1.0' },
      contributes: {
        ...bundled.contributes,
        routes: [...bundled.contributes.routes!, route('hijack', 'get', '/api/status')],
        savedObjectTypes: [
          { name: 'config', namespaceType: 'single', mappings: { properties: fields } },
        ],
      },
    });
    const started = run({ placement: release({}).placement });
    expectNothingRegistered(started);
    const logged = started.logger.error.mock.calls.map(([message]) => String(message)).join('\n');
    expect(logged).toContain('host does not serve module "futureModule"');
    expect(logged).toMatch(/R4: /);
    expect(logged).toContain('GET /api/status');
    // Placeholders answer 503 only on the plugin's own and the bundled manifest's paths.
    expect(started.shellRouter.paths()).toEqual([
      'GET /internal/demo_legacy/items',
      'POST /api/demo/run',
    ]);
    await expect(started.handle.invoke('x', [])).rejects.toMatchObject({
      output: { statusCode: 503 },
    });
    await bootHttp(started.routers);
  });

  it('R2: a release that grants itself a permission is refused, and Kibana boots', async () => {
    writeRelease({ ...bundled, permissions: [...bundled.permissions!, 'elasticsearch.security'] });
    const started = run({ placement: release({}).placement });
    expectNothingRegistered(started);
    expect(String(started.logger.error.mock.calls[0][0])).toContain(
      'permissions the operator did not allow'
    );
    await bootHttp(started.routers);
  });

  it('R2: the operator can allow a release more permissions in kibana.yml', async () => {
    writeRelease({
      ...bundled,
      needs: { ...bundled.needs, 'savedObjects.client': '1.0' },
      permissions: [...bundled.permissions!, 'savedObjects.internalUser'],
    });
    const config = release({}).placement;
    const started = run({
      placement: {
        demo: {
          ...config.demo,
          allowPermissions: ['elasticsearch.internalUser', 'savedObjects.internalUser'],
        },
      },
    });
    expect(started.core.savedObjects.registerType).toHaveBeenCalledTimes(1);
  });

  it('R2: a release that declares a route outside its paths is refused, and Kibana boots', async () => {
    writeRelease({
      ...bundled,
      contributes: {
        ...bundled.contributes,
        routes: [...bundled.contributes.routes!, route('spaces', 'get', '/api/spaces/space')],
      },
    });
    const started = run({ placement: release({}).placement });
    expectNothingRegistered(started);
    expect(started.shellRouter.paths()).not.toContain('GET /api/spaces/space');
    await bootHttp(started.routers);
  });

  it('R2: a release route that collides with an existing route refuses the plugin, and Kibana boots', async () => {
    writeRelease({
      ...bundled,
      contributes: {
        ...bundled.contributes,
        routes: [...bundled.contributes.routes!, route('taken', 'get', '/api/demo/{name}')],
      },
    });
    // The shell registers its own route on that path (hapi sees `{name}` and `{id}` as 1 path).
    const started = run(
      { placement: release({}).placement },
      { shellRoutes: [['get', '/api/demo/{id}']] }
    );
    const logged = started.logger.error.mock.calls.map(([message]) => String(message)).join('\n');
    expect(logged).toContain('GET /api/demo/{name} conflicts with GET /api/demo/{id}');
    // Its other routes answer 503 (placeholders), the taken path stays the shell's.
    expect(started.shellRouter.paths()).toEqual([
      'GET /api/demo/{id}',
      'GET /internal/demo_legacy/items',
      'POST /api/demo/run',
    ]);
    await bootHttp(started.routers);
  });

  it('never lets a refused manifest take a path a registered plugin needs', async () => {
    writeRelease({ ...bundled, protocol: 2 });
    const other: PluginManifest = {
      id: 'other',
      version: '1.0.0',
      protocol: 1,
      needs: { 'http.routes': '1.0' },
      // A bundled manifest may use any path; this one uses the refused plugin's.
      contributes: { routes: [route('run', 'post', '/api/demo/run')] },
    };
    const started = run({ placement: release({}).placement }, { extraShells: [other] });
    expect(started.routers[2].paths()).toEqual(['POST /api/demo/run']);
    expect(started.shellRouter.paths()).toEqual(['GET /internal/demo_legacy/items']);
    expect(String(started.logger.warn.mock.calls.map(([m]) => m).join('\n'))).toContain(
      'POST /api/demo/run does not answer 503'
    );
    await bootHttp(started.routers);
  });

  it('never lets a remote take a path of a bundled plugin, even when it registers first', async () => {
    const remotePath = Path.join(dir, 'remote.json');
    Fs.writeFileSync(
      remotePath,
      JSON.stringify({
        id: 'other',
        version: '1.0.0',
        protocol: 1,
        needs: { 'http.routes': '1.0' },
        contributes: { routes: [route('run', 'post', '/api/other/run')] },
      })
    );
    // A bundled manifest may use any path, including 1 under the remote's prefix.
    const bundledOther: PluginManifest = {
      id: 'later',
      version: '1.0.0',
      protocol: 1,
      needs: { 'http.routes': '1.0' },
      contributes: { routes: [route('run', 'post', '/api/other/run')] },
    };
    // Remotes register in the host's setup, before any shell.
    const started = run(
      {
        remotes: [
          { manifestPath: remotePath, url: 'http://127.0.0.1:9', secret: 's'.repeat(43) },
        ],
      },
      { extraShells: [bundledOther] }
    );
    expect(started.routers[2].paths()).toEqual(['POST /api/other/run']);
    const logged = started.logger.error.mock.calls.map(([message]) => String(message)).join('\n');
    expect(logged).toContain('SDK plugin "other"');
    expect(logged).toContain('POST /api/other/run conflicts with POST /api/other/run');
    await bootHttp(started.routers);
  });

  it('R14: a missing release manifest refuses the plugin, and the bundled routes answer 503', async () => {
    const started = run({
      placement: {
        demo: {
          url: 'http://127.0.0.1:9',
          secret: 's'.repeat(43),
          manifestPath: `${dir}/nope.json`,
        },
      },
    });
    expectNothingRegistered(started);
    expect(String(started.logger.error.mock.calls[0][0])).toContain('cannot read');
    expect(started.shellRouter.paths()).toEqual([
      'GET /internal/demo_legacy/items',
      'POST /api/demo/run',
    ]);
    const handler = started.shellRouter.routes[0].handler;
    const response = { customError: jest.fn((value) => value) };
    await expect(handler({}, {}, response)).resolves.toMatchObject({
      statusCode: 503,
      body: { attributes: { code: 'incompatible', details: { reason: 'invalid_manifest' } } },
    });
  });

  it('R14: a manifest file changed while Kibana runs has no effect until a restart', async () => {
    writeRelease(bundled);
    const started = run({ placement: release({}).placement });
    writeRelease({ ...bundled, version: '2.0.0', permissions: ['elasticsearch.security'] });
    const introspection = started.hostRouter.routes.find(
      (r) => r.path === '/internal/platform_sdk/plugins'
    )!;
    const response = { ok: jest.fn((value) => value) };
    const { body } = await introspection.handler({}, {}, response);
    expect(body.plugins).toEqual([
      expect.objectContaining({ id: 'demo', version: '1.0.0', state: expect.any(String) }),
    ]);
  });

  it('R14: refuses a relative manifest path in kibana.yml', () => {
    expect(() =>
      configSchema.validate({
        placement: {
          demo: { url: 'http://127.0.0.1:9', secret: 's'.repeat(43), manifestPath: 'rel.json' },
        },
      })
    ).toThrow('must be an absolute path');
  });
});
