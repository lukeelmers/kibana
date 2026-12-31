/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { execFile, spawn, type ChildProcess } from 'child_process';
import { once } from 'events';
import Fs from 'fs';
import Os from 'os';
import Path from 'path';
import Readline from 'readline';
import { promisify } from 'util';
import { REPO_ROOT } from '@kbn/repo-info';
import { PROCESS_BOOTSTRAP_PATH, generateSecret } from '@kbn/platform-sdk-node';
import { testPluginManifest } from '../__fixtures__/test_plugin';
import { manifestHash } from '../manifest_source';

jest.setTimeout(180_000);

const SDK = Path.resolve(REPO_ROOT, 'src/platform/packages/shared/kbn-platform-sdk');
const KIT = Path.join(SDK, 'scripts/check_plugin.mjs');
const ENTRY = Path.resolve(__dirname, '../__fixtures__/test_plugin_entry.ts');
const FIXTURE = Path.resolve(__dirname, '../__fixtures__/kit_fixture_plugin.js');

const readyPort = (child: ChildProcess) =>
  new Promise<number>((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`plugin exited early with ${code}`)));
    Readline.createInterface({ input: child.stdout! }).on('line', (line) => {
      if (line.includes('"type":"ready"')) resolve(JSON.parse(line).port);
    });
  });

const stop = async (child: ChildProcess) => {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    await exited;
  }
};

/** Runs the kit; the secret goes by env, as the kit recommends. */
const kit = async (port: number, secret: string, manifestPath: string, extra: string[] = []) => {
  const args = [KIT, '--url', `http://127.0.0.1:${port}`, '--manifest', manifestPath];
  args.push('--spec', Path.join(SDK, 'spec'), ...extra);
  try {
    const { stdout } = await promisify(execFile)(process.execPath, args, {
      env: { ...process.env, KBN_SDK_SECRET: secret },
    });
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.code as number, stdout: String(error.stdout) + String(error.stderr) };
  }
};

/** The conformance kit (`kbn-platform-sdk/scripts/check_plugin.mjs`) on the host's test plugin. */
describe('conformance kit', () => {
  let child: ChildProcess;
  let port: number;
  const secret = generateSecret();
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'sdk-conformance-'));

  beforeAll(async () => {
    child = spawn(process.execPath, [PROCESS_BOOTSTRAP_PATH, ENTRY], {
      env: {
        PATH: process.env.PATH,
        KBN_SDK_SECRET: secret,
        KBN_SDK_LISTEN_HOST: '127.0.0.1',
        KBN_SDK_LISTEN_PORT: '0',
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    port = await readyPort(child);
  });

  afterAll(async () => {
    await stop(child);
    Fs.rmSync(dir, { recursive: true, force: true });
  });

  const runKit = async (manifest: unknown) => {
    const manifestPath = Path.join(dir, `manifest-${Math.random()}.json`);
    Fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    // `crash` exits the process, `slow` waits for a minute and `boom` answers 500 on purpose.
    return kit(port, secret, manifestPath, ['--skip-routes', 'crash,slow', '--allow-5xx', 'boom']);
  };

  it('passes a conforming plugin, and reports the hash the host compares', async () => {
    const { code, stdout } = await runKit(testPluginManifest);
    expect(stdout).not.toContain('FAIL');
    expect(code).toBe(0);
    expect(stdout).toContain(
      `PASS the process serves the released manifest (same hash) - ${manifestHash(testPluginManifest)}`
    );
  });

  it('fails when the process serves another manifest than the released one', async () => {
    const { code, stdout } = await runKit({ ...testPluginManifest, version: '9.9.9' });
    expect(code).toBe(1);
    expect(stdout).toMatch(/^FAIL the process serves the released manifest/m);
  });
});

/**
 * Plugins that break 1 rule each (`__fixtures__/kit_fixture_plugin.js`, plain Node on the wire
 * protocol): the kit must FAIL every one of them, on the check for that rule.
 */
describe('conformance kit on defective plugins', () => {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'sdk-conformance-defects-'));
  const manifest = {
    id: 'kitFixture',
    version: '1.0.0',
    protocol: 1,
    needs: { logging: '1.0', 'http.routes': '1.0', licensing: '1.0' },
    contributes: {
      routes: [
        {
          id: 'ping',
          method: 'get',
          path: '/internal/kit_fixture/ping',
          access: 'internal',
          security: { authz: { enabled: false, reason: 'test fixture' } },
        },
      ],
    },
  };
  const children: ChildProcess[] = [];

  afterAll(async () => {
    await Promise.all(children.map(stop));
    Fs.rmSync(dir, { recursive: true, force: true });
  });

  const runOn = async (defect: string, served: unknown = manifest, extra: string[] = []) => {
    const manifestPath = Path.join(dir, `${defect || 'baseline'}.json`);
    Fs.writeFileSync(manifestPath, JSON.stringify(served));
    const secret = generateSecret();
    const child = spawn(process.execPath, [FIXTURE], {
      env: {
        PATH: process.env.PATH,
        KBN_SDK_SECRET: secret,
        MANIFEST_PATH: manifestPath,
        DEFECT: defect,
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    children.push(child);
    const result = await kit(await readyPort(child), secret, manifestPath, extra);
    await stop(child);
    return result;
  };

  it('passes the fixture without a defect', async () => {
    const { code, stdout } = await runOn('');
    expect(stdout).not.toContain('FAIL');
    expect(stdout).toContain('PASS host calls carry the secret');
    expect(code).toBe(0);
  });

  it.each([
    ['route_500', /^FAIL route ping: answers an envelope with unknown fields without a 5xx/m],
    ['no_callback_auth', /^FAIL POST \/v1\/tasks@1\/run with a wrong or no secret is 401/m],
    ['host_no_scope_token', /^FAIL host calls carry .* kbn-sdk-scope is not the token/m],
    ['host_wrong_major', /^FAIL host calls carry .* major 2 of licensing, negotiated 1/m],
    ['ignores_instance', /^FAIL a callback from a Kibana instance that did not init/m],
  ])('fails a plugin with defect %s', async (defect, failure) => {
    const { code, stdout } = await runOn(defect);
    expect(code).toBe(1);
    expect(stdout).toMatch(failure);
  });

  it('accepts a 5xx on a route listed in --allow-5xx', async () => {
    const { code, stdout } = await runOn('route_500', manifest, ['--allow-5xx', 'ping']);
    expect(stdout).toContain('(5xx allowed)');
    expect(code).toBe(0);
  });

  it('fails an invalid manifest, even when the process serves the same one', async () => {
    const invalid = {
      ...manifest,
      contributes: { routes: [{ ...manifest.contributes.routes[0], path: 'internal/no_slash' }] },
    };
    const { code, stdout } = await runOn('', invalid);
    expect(code).toBe(1);
    expect(stdout).toMatch(/^FAIL the manifest is valid .* - .*path/m);
    expect(stdout).toContain('PASS the process serves the released manifest');
  });

  it('fails a manifest that breaks the rolling upgrade rule (R10)', async () => {
    const r10 = {
      ...manifest,
      needs: { ...manifest.needs, 'savedObjects.types': '1.0' },
      contributes: {
        ...manifest.contributes,
        savedObjectTypes: [
          {
            name: 'kit_fixture_thing',
            hidden: false,
            namespaceType: 'single',
            mappings: {
              dynamic: false,
              properties: { title: { type: 'text' }, owner: { type: 'keyword' } },
            },
            modelVersions: {
              '1': {
                changes: [],
                schemas: {
                  attributes: { type: 'object', properties: { title: { type: 'string' } } },
                },
              },
              '2': {
                changes: [
                  { type: 'mappings_addition', addedMappings: { owner: { type: 'keyword' } } },
                ],
                schemas: {
                  attributes: {
                    type: 'object',
                    properties: { title: { type: 'string' }, owner: { type: 'string' } },
                    required: ['owner'],
                  },
                },
              },
            },
          },
        ],
      },
    };
    const { code, stdout } = await runOn('', r10);
    expect(stdout).toMatch(
      /^FAIL the manifest is valid .* R10: saved object type "kit_fixture_thing"/m
    );
    expect(code).toBe(1);
  });

  it('fails when the manifest cannot be validated, unless told to skip', async () => {
    const missing = ['--validator', Path.join(dir, 'no_such_validator.js')];
    const failed = await runOn('', manifest, missing);
    expect(failed.code).toBe(1);
    expect(failed.stdout).toMatch(/^FAIL the manifest is valid .* could not run/m);
    const skipped = await runOn('', manifest, [...missing, '--skip-manifest-validation']);
    expect(skipped.stdout).toMatch(/^SKIP the manifest is valid/m);
    expect(skipped.code).toBe(0);
  });
});
