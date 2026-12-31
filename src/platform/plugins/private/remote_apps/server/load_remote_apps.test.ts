/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { createHash } from 'crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { loggingSystemMock } from '@kbn/core/server/mocks';
import { loadRemoteApps } from './load_remote_apps';

const sri = (content: string) => `sha512-${createHash('sha512').update(content).digest('base64')}`;

const manifest = (id: string, files: Record<string, string>, overrides = {}) => ({
  id,
  version: '1.0.0',
  protocol: 1,
  title: id,
  needs: { http: '1.0' },
  shared: { react: '^18.2.0' },
  contributes: { app: { id, title: id } },
  bundle: { entry: 'bundle.js', files },
  ...overrides,
});

describe('loadRemoteApps', () => {
  let root: string;
  let logger: ReturnType<typeof loggingSystemMock.createLogger>;

  const writeRemote = (
    name: string,
    content: unknown,
    files: Record<string, string> = { 'bundle.js': 'code' }
  ) => {
    const dir = join(root, name);
    mkdirSync(dir);
    writeFileSync(
      join(dir, 'manifest.json'),
      typeof content === 'string' ? content : JSON.stringify(content)
    );
    for (const [file, body] of Object.entries(files)) {
      writeFileSync(join(dir, file), body);
    }
    return dir;
  };

  const errors = () => loggingSystemMock.collect(logger).error.map(([message]) => message);

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'remote-apps-')));
    logger = loggingSystemMock.createLogger();
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('loads valid remotes with their verified files and a build id', () => {
    const files = { 'bundle.js': sri('code'), 'bundle.js.map': sri('{}') };
    const dir = writeRemote('a', manifest('a', files), {
      'bundle.js': 'code',
      'bundle.js.map': '{}',
    });
    const [app] = loadRemoteApps([dir], logger);

    expect(errors()).toEqual([]);
    expect(app.manifest).toEqual(manifest('a', files));
    expect(app.dir).toBe(dir);
    expect(app.buildId).toMatch(/^[0-9a-f]{16}$/);
    expect([...app.files.keys()]).toEqual(['bundle.js', 'bundle.js.map']);
    expect(app.files.get('bundle.js')).toEqual({
      body: Buffer.from('code'),
      contentType: 'text/javascript; charset=utf-8',
    });
    expect(app.files.get('bundle.js.map')?.contentType).toBe('application/json; charset=utf-8');
  });

  it('changes the build id when a file changes', () => {
    const a = loadRemoteApps(
      [writeRemote('a', manifest('a', { 'bundle.js': sri('one') }), { 'bundle.js': 'one' })],
      logger
    );
    const b = loadRemoteApps(
      [writeRemote('b', manifest('a', { 'bundle.js': sri('two') }), { 'bundle.js': 'two' })],
      logger
    );
    expect(a[0].buildId).not.toBe(b[0].buildId);
  });

  it('skips and logs remotes that cannot be used', () => {
    const outside = join(root, 'outside-secret.js');
    writeFileSync(outside, 'secret');
    const symlinked = writeRemote(
      'symlink',
      manifest('symlink', { 'bundle.js': sri('secret') }),
      {}
    );
    symlinkSync(outside, join(symlinked, 'bundle.js'));

    const paths = [
      join(root, 'missing'),
      writeRemote('not-json', '{'),
      writeRemote('invalid', manifest('invalid', { 'bundle.js': sri('code') }, { version: 'one' })),
      writeRemote('traversal', {
        ...manifest('traversal', { 'bundle.js': sri('code') }),
        bundle: { entry: '../1.0.0/bundle.js', files: { '../1.0.0/bundle.js': sri('code') } },
      }),
      writeRemote('no-file', manifest('noFile', { 'bundle.js': sri('code') }), {}),
      writeRemote('tampered', manifest('tampered', { 'bundle.js': sri('original') }), {
        'bundle.js': 'changed',
      }),
      symlinked,
      writeRemote('good', manifest('good', { 'bundle.js': sri('code') })),
      writeRemote('duplicate', manifest('good', { 'bundle.js': sri('code') })),
    ];

    expect(loadRemoteApps(paths, logger).map((app) => app.manifest.id)).toEqual(['good']);
    expect(errors()).toEqual([
      expect.stringMatching(/missing\]: cannot read manifest.json: ENOENT/),
      expect.stringMatching(/not-json\]: cannot read manifest.json: /),
      expect.stringMatching(/invalid\]: invalid manifest.json: "manifest.version" must match/),
      expect.stringMatching(
        /traversal\]: invalid manifest.json: "manifest.bundle.entry" must match/
      ),
      expect.stringMatching(/no-file\]: file \[bundle.js\] does not exist/),
      expect.stringMatching(/tampered\]: file \[bundle.js\] does not match its integrity value/),
      expect.stringMatching(/symlink\]: file \[bundle.js\] must be a regular file inside/),
      expect.stringMatching(/duplicate\]: id \[good\] or app id \[good\] is already used by/),
    ]);
  });

  it('keeps unlisted files, dotfiles and other types out of the served set', () => {
    const dir = writeRemote('a', manifest('a', { 'bundle.js': sri('code') }), {
      'bundle.js': 'code',
      '.env': 'SECRET=hunter2',
      'page.html': '<script>alert(1)</script>',
      'manifest.json.bak': '{}',
    });
    const [app] = loadRemoteApps([dir], logger);
    expect([...app.files.keys()]).toEqual(['bundle.js']);
  });
});
