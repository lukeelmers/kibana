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
    port = await new Promise<number>((resolve, reject) => {
      child.once('exit', (code) => reject(new Error(`plugin exited early with ${code}`)));
      Readline.createInterface({ input: child.stdout! }).on('line', (line) => {
        if (line.includes('"type":"ready"')) resolve(JSON.parse(line).port);
      });
    });
  });

  afterAll(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
    Fs.rmSync(dir, { recursive: true, force: true });
  });

  const runKit = async (manifest: unknown) => {
    const manifestPath = Path.join(dir, `manifest-${Math.random()}.json`);
    Fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const args = [KIT, '--url', `http://127.0.0.1:${port}`, '--secret', secret];
    args.push('--manifest', manifestPath, '--spec', Path.join(SDK, 'spec'));
    // `crash` exits the process and `slow` waits for a minute.
    args.push('--skip-routes', 'crash,slow');
    try {
      const { stdout } = await promisify(execFile)(process.execPath, args);
      return { code: 0, stdout };
    } catch (error) {
      return { code: error.code as number, stdout: String(error.stdout) + String(error.stderr) };
    }
  };

  it('passes a conforming plugin, and reports the hash the host compares', async () => {
    const { code, stdout } = await runKit(testPluginManifest);
    expect(stdout).not.toContain('FAIL');
    expect(code).toBe(0);
    expect(stdout).toContain(
      `PASS the process serves the released manifest (same hash) - ${manifestHash(testPluginManifest)}`
    );
  });

  it('fails when the process is another artifact than the released manifest', async () => {
    const { code, stdout } = await runKit({ ...testPluginManifest, version: '9.9.9' });
    expect(code).toBe(1);
    expect(stdout).toMatch(/^FAIL the process serves the released manifest/m);
  });
});
