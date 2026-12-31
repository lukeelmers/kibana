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
import { execFileSync } from 'child_process';
import { validateManifest } from '../src/manifest';

const EXAMPLES_DIR = Path.resolve(__dirname, '../spec/examples');
const CHECK_SPEC = Path.resolve(__dirname, '../scripts/check_spec.js');

const examples = (dir: string) =>
  Fs.readdirSync(Path.join(EXAMPLES_DIR, dir)).map((file) => {
    const path = Path.join(EXAMPLES_DIR, dir, file);
    return { file, path, manifest: JSON.parse(Fs.readFileSync(path, 'utf8')) as unknown };
  });

const all = [...examples('valid'), ...examples('invalid'), ...examples('invalid_semantic')];

// Ajv compiles with `new Function`, which Kibana's Jest setup disallows, so it runs in a plain
// Node process.
const ajv: Record<string, { valid: boolean; errors: unknown[] }> = JSON.parse(
  execFileSync(process.execPath, [CHECK_SPEC, ...all.map((example) => example.path)], {
    encoding: 'utf8',
  })
);

describe('manifest.schema.json (Ajv) and validateManifest agree on every example', () => {
  it.each(examples('valid'))('$file is valid for both', ({ path, manifest }) => {
    expect(ajv[path]).toEqual({ valid: true, errors: [] });
    expect(validateManifest(manifest)).toEqual([]);
  });

  it.each(examples('invalid'))('$file is invalid for both', ({ path, manifest }) => {
    expect(ajv[path].valid).toBe(false);
    expect(validateManifest(manifest)).not.toEqual([]);
  });

  it.each(examples('invalid_semantic'))(
    '$file passes the schema and fails the cross-field rules',
    ({ path, manifest }) => {
      expect(ajv[path].valid).toBe(true);
      expect(validateManifest(manifest)).not.toEqual([]);
    }
  );
});
