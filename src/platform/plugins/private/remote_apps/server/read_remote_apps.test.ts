/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { loggingSystemMock } from '@kbn/core/server/mocks';
import { readRemoteApps } from './read_remote_apps';

const manifest = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  version: '1.0.0',
  title: id,
  sdk: { requires: { http: 1 } },
  shared: { react: '^18.2.0' },
  app: { id, title: id },
  bundle: { entry: 'bundle.js' },
  ...overrides,
});

describe('readRemoteApps', () => {
  let root: string;
  let logger: ReturnType<typeof loggingSystemMock.createLogger>;

  const writeRemote = (name: string, content: unknown, { withBundle = true } = {}) => {
    const dir = join(root, name);
    mkdirSync(dir);
    writeFileSync(
      join(dir, 'manifest.json'),
      typeof content === 'string' ? content : JSON.stringify(content)
    );
    if (withBundle) {
      writeFileSync(join(dir, 'bundle.js'), '');
    }
    return dir;
  };

  const errors = () => loggingSystemMock.collect(logger).error.map(([message]) => message);

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'remote-apps-'));
    logger = loggingSystemMock.createLogger();
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('returns valid remotes with their absolute directory', () => {
    const dir = writeRemote('a', manifest('a'));
    expect(readRemoteApps([dir], logger)).toEqual([{ manifest: manifest('a'), dir }]);
    expect(errors()).toEqual([]);
  });

  it('skips and logs remotes that cannot be used', () => {
    const paths = [
      join(root, 'missing'),
      writeRemote('not-json', '{'),
      writeRemote('invalid', manifest('invalid', { version: 'one' })),
      writeRemote('no-bundle', manifest('noBundle'), { withBundle: false }),
      writeRemote('good', manifest('good')),
      writeRemote('duplicate', manifest('good')),
    ];

    expect(readRemoteApps(paths, logger).map((app) => app.manifest.id)).toEqual(['good']);
    expect(errors()).toEqual([
      expect.stringMatching(/missing\]: cannot read manifest.json: ENOENT/),
      expect.stringMatching(/not-json\]: cannot read manifest.json: /),
      expect.stringMatching(
        /invalid\]: invalid manifest.json: version must be a valid semver version/
      ),
      expect.stringMatching(/no-bundle\]: bundle entry \[bundle.js\] does not exist/),
      expect.stringMatching(/duplicate\]: id \[good\] or app id \[good\] is already used by/),
    ]);
  });
});
