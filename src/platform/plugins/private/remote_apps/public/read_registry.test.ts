/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import Fs from 'fs';
import Path from 'path';
import { coreMock } from '@kbn/core/public/mocks';
import { REGISTRY_UI_SETTING } from '../common';
import { readRegistry } from './read_registry';

const example = (dir: string, file: string) =>
  JSON.parse(
    Fs.readFileSync(
      Path.resolve(
        __dirname,
        '../../../../packages/shared/kbn-platform-sdk-browser/spec/examples',
        dir,
        `${file}.json`
      ),
      'utf8'
    )
  );

const valid = example('valid', 'hello_remote');
const buildId = '0123456789abcdef';

const setup = (entry: unknown) => {
  const { uiSettings } = coreMock.createSetup();
  uiSettings.getAll.mockReturnValue(
    entry === undefined ? {} : ({ [REGISTRY_UI_SETTING]: entry } as never)
  );
  const logError = jest.fn();
  return { remotes: readRegistry(uiSettings, logError), logError };
};

describe('readRegistry', () => {
  it('returns nothing when the server registered nothing', () => {
    expect(setup(undefined)).toEqual({ remotes: [], logError: expect.any(Function) });
  });

  it('returns validated remotes from the value the server registered', () => {
    const { remotes, logError } = setup({
      value: { remotes: [{ manifest: valid, buildId }], allowIncompatible: ['helloRemote'] },
    });
    expect(remotes).toEqual([{ manifest: valid, buildId, allowIncompatible: true }]);
    expect(logError).not.toHaveBeenCalled();
  });

  // Regression test for the injection in the review (U2): a stored user value replaced the
  // registry, removed the real remote and registered one whose entry pointed at another
  // remote's file. The stored value is ignored and reported.
  it('never uses a stored user value', () => {
    const injected = {
      remotes: [
        {
          manifest: {
            ...valid,
            id: 'probeLate',
            contributes: { app: { id: 'injectedApp', title: 'Injected' } },
            bundle: { entry: '../1.0.0/bundle.js', files: { '../1.0.0/bundle.js': 'x' } },
          },
          buildId,
        },
      ],
      allowIncompatible: ['probeLate'],
    };
    const { remotes, logError } = setup({
      value: { remotes: [{ manifest: valid, buildId }], allowIncompatible: [] },
      userValue: injected,
    });
    expect(remotes.map(({ manifest }) => manifest.contributes.app.id)).toEqual(['helloRemote']);
    expect(remotes[0].allowIncompatible).toBe(false);
    expect(logError).toHaveBeenCalledWith(
      expect.stringContaining('ignoring a stored value for remoteApps:registry')
    );
  });

  it('registers nothing when only a user value exists', () => {
    const { remotes } = setup({
      userValue: { remotes: [{ manifest: valid, buildId }], allowIncompatible: [] },
    });
    expect(remotes).toEqual([]);
  });

  it.each([
    ['entry_traversal', 'invalid'],
    ['entry_url', 'invalid'],
    ['entry_absolute', 'invalid'],
    ['proto_need', 'invalid'],
    ['shared_star', 'invalid_semantic'],
  ])('skips a manifest the validator refuses (%s)', (file, dir) => {
    const { remotes, logError } = setup({
      value: {
        remotes: [
          { manifest: example(dir, file), buildId },
          { manifest: valid, buildId },
        ],
        allowIncompatible: [],
      },
    });
    expect(remotes.map(({ manifest }) => manifest.id)).toEqual(['helloRemote']);
    expect(logError).toHaveBeenCalledWith(
      expect.stringContaining('skipping an invalid remote app')
    );
  });

  it('skips a remote with a malformed build id', () => {
    const { remotes } = setup({
      value: { remotes: [{ manifest: valid, buildId: '../x' }], allowIncompatible: [] },
    });
    expect(remotes).toEqual([]);
  });

  it.each([null, 'x', [], { remotes: {} }, { remotes: [], allowIncompatible: [1] }])(
    'registers nothing for a malformed registry %j',
    (value) => {
      const { remotes, logError } = setup({ value });
      expect(remotes).toEqual([]);
      expect(logError).toHaveBeenCalledWith(expect.stringContaining('is malformed'));
    }
  );
});
