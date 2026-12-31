/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { SavedObjectTypeDeclaration } from '@kbn/platform-sdk';
import { checkSavedObjectDrift } from './drift';

const type: SavedObjectTypeDeclaration = {
  name: 'p-thing',
  namespaceType: 'single',
  mappings: { dynamic: false, properties: { title: { type: 'keyword' } } },
  modelVersions: { '1': { changes: [] }, '2': { changes: [] } },
};

function coreWith(storedModelVersion: number | undefined, properties: object) {
  return {
    savedObjects: { getIndexForType: () => '.kibana' },
    elasticsearch: {
      client: {
        asInternalUser: {
          indices: {
            getMapping: async () => ({
              '.kibana_9.4.0_001': {
                mappings: {
                  _meta: {
                    mappingVersions:
                      storedModelVersion === undefined
                        ? {}
                        : { 'p-thing': `10.${storedModelVersion}.0` },
                  },
                  properties: { 'p-thing': { properties } },
                },
              },
            }),
          },
        },
      },
    },
  } as any;
}

describe('checkSavedObjectDrift', () => {
  it('passes when the index is at the declared model version with the declared mappings', async () => {
    await expect(
      checkSavedObjectDrift([type], coreWith(2, { title: { type: 'keyword' } }))
    ).resolves.toEqual({ problems: [], warnings: [] });
  });

  it('refuses a release older than the model version the cluster migrated to, with a rollback message', async () => {
    const { problems } = await checkSavedObjectDrift([type], coreWith(3, {}));
    expect(problems).toEqual([
      expect.stringContaining('is at model version 3, migrated by a newer release of the plugin'),
    ]);
    expect(problems[0]).toContain('deploy a release that declares model version 3 or later');
  });

  it('refuses mappings changed without a model version', async () => {
    const { problems } = await checkSavedObjectDrift([type], coreWith(2, {}));
    expect(problems).toEqual([expect.stringContaining('not mapped in .kibana: title')]);
  });

  it('only warns when the index is behind (core did not migrate this type yet)', async () => {
    const result = await checkSavedObjectDrift([type], coreWith(1, {}));
    expect(result.problems).toEqual([]);
    expect(result.warnings).toEqual([expect.stringContaining('mappings not compared')]);
  });
});
