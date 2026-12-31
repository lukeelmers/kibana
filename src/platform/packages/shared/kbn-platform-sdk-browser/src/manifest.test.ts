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
import { validateManifest, isValidManifest } from './manifest';

const EXAMPLES_DIR = Path.resolve(__dirname, '../spec/examples');
const read = (dir: string, file: string) =>
  JSON.parse(Fs.readFileSync(Path.join(EXAMPLES_DIR, dir, `${file}.json`), 'utf8'));
const files = (dir: string) =>
  Fs.readdirSync(Path.join(EXAMPLES_DIR, dir)).map((file) => file.replace(/\.json$/, ''));

describe('validateManifest', () => {
  it.each(files('valid'))('accepts spec/examples/valid/%s', (file) => {
    expect(validateManifest(read('valid', file))).toEqual([]);
  });

  it.each([...files('invalid'), ...files('invalid_semantic')].map((file) => [file]))(
    'rejects spec/examples/invalid*/%s',
    (file) => {
      const dir = files('invalid').includes(file) ? 'invalid' : 'invalid_semantic';
      expect(validateManifest(read(dir, file))).not.toEqual([]);
    }
  );

  it('reports where the problem is', () => {
    expect(validateManifest(read('invalid', 'entry_traversal'))).toEqual([
      expect.stringContaining('"manifest.bundle.entry" must match'),
      expect.stringContaining('"manifest.bundle.files.../1.0.0/bundle.js (name)" must match'),
    ]);
    expect(validateManifest(read('invalid', 'proto_need'))).toEqual([
      expect.stringContaining('"manifest.needs.__proto__ (name)" must match'),
    ]);
    expect(validateManifest(read('invalid', 'proto_top_level_key'))).toEqual([
      'unknown field "manifest.__proto__"',
    ]);
    expect(validateManifest(read('invalid_semantic', 'shared_star'))).toEqual([
      '"manifest.shared.react" must have a lower bound (0.0.0 satisfies it)',
    ]);
    expect(validateManifest(read('invalid_semantic', 'shared_not_a_range'))).toEqual([
      '"manifest.shared.react" must be a valid semver range',
    ]);
    expect(validateManifest(read('invalid_semantic', 'entry_not_in_files'))).toEqual([
      '"manifest.bundle.entry" must be a key of "manifest.bundle.files"',
    ]);
  });

  it('never throws, whatever it is given', () => {
    const cyclic: Record<string, unknown> = { ...read('valid', 'minimal') };
    cyclic.uiSettings = [cyclic, cyclic];
    const throwing = Object.defineProperty({ ...read('valid', 'minimal') }, 'title', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    for (const input of [undefined, null, 1, 'x', [], () => {}, cyclic, throwing]) {
      expect(() => validateManifest(input)).not.toThrow();
      expect(validateManifest(input)).not.toEqual([]);
    }
  });

  it('is a type guard', () => {
    expect(isValidManifest(read('valid', 'hello_remote'))).toBe(true);
    expect(isValidManifest({})).toBe(false);
  });
});
