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

import { CATALOG_MODULES, catalogStructure } from './registry';

interface CatalogJsonOperation {
  name: string;
  role: string;
  replaces: Array<{ api: string; plugins: number }>;
}
interface CatalogJsonModule {
  name: string;
  version: string;
  status: string;
  operations: CatalogJsonOperation[];
}

const catalogJson: { modules: CatalogJsonModule[] } = JSON.parse(
  Fs.readFileSync(Path.join(__dirname, 'catalog.json'), 'utf8')
);

describe('platform SDK catalog', () => {
  // elasticsearch is at 1.1 (`as: taskUser`), as in the implementation branch.
  it('has unique module names at a 1.x version', () => {
    const names = CATALOG_MODULES.map((m) => m.name);
    expect(new Set(names).size).toBe(names.length);
    for (const m of CATALOG_MODULES) expect(m.version).toMatch(/^1\.\d+$/);
  });

  // A few operations are new and replace nothing (e.g. featureFlags declarations, overlays close).
  // `contract` serves contracts plugins provide, which the audit does not count as API usage.
  it('replaces at least 1 Kibana API per module, each with a positive plugin count', () => {
    for (const m of catalogStructure()) {
      if (m.name === 'contract') continue;
      const replaced = [
        ...[...m.contributions, ...m.hostCalls, ...m.callbacks].flatMap((op) => op.replaces),
        ...m.coveredWithoutOperation,
      ];
      expect(replaced.length).toBeGreaterThan(0);
      for (const r of replaced) expect(r.plugins).toBeGreaterThan(0);
    }
  });

  it('declares every permission an operation requires', () => {
    for (const m of CATALOG_MODULES) {
      const declared = new Set(m.permissions.map((p) => p.name));
      for (const op of [...Object.values(m.hostCalls), ...Object.values(m.callbacks)]) {
        if (op.permission) expect(declared).toContain(op.permission);
      }
    }
  });

  it('uses every permission a module declares', () => {
    for (const m of CATALOG_MODULES) {
      const used = new Set(
        [...Object.values(m.hostCalls), ...Object.values(m.callbacks)].map((op) => op.permission)
      );
      for (const p of m.permissions) expect([m.name, used.has(p.name)]).toEqual([m.name, true]);
    }
  });

  it('matches catalog.json (regenerate with scripts/build_catalog.js)', () => {
    const fromTs = catalogStructure().map((m) => ({
      name: m.name,
      version: m.version,
      status: m.status,
      operations: [
        ...m.contributions.map((e) => ({
          name: e.name,
          role: 'contribution',
          replaces: e.replaces,
        })),
        ...m.hostCalls.map((e) => ({ name: e.name, role: 'hostCall', replaces: e.replaces })),
        ...m.callbacks.map((e) => ({ name: e.name, role: 'callback', replaces: e.replaces })),
        ...m.coveredWithoutOperation.map((e) => ({
          name: e.api,
          role: 'coveredWithoutOperation',
          replaces: [{ api: e.api, plugins: e.plugins }],
        })),
      ],
    }));
    const fromJson = catalogJson.modules.map((m) => ({
      name: m.name,
      version: m.version,
      status: m.status,
      operations: m.operations.map((o) => ({
        name: o.name,
        role: o.role,
        replaces: o.replaces.map((r) => ({ api: r.api, plugins: r.plugins })),
      })),
    }));
    expect(fromJson).toEqual(fromTs);
  });
});
