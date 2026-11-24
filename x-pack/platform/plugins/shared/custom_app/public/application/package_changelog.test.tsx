/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import React from 'react';
import { render, screen } from '@testing-library/react';
import type { HttpStart } from '@kbn/core/public';
import type { AppPackage } from './app_packages';
import { PackageChangelog, toChanges } from './package_changelog';

describe('toChanges', () => {
  const changelog = [
    { version: '0.1.0', changes: [{ description: 'Initial version', type: 'enhancement' }] },
    { version: '0.1.2', changes: [{ description: 'Fixes the tile', type: 'bugfix' }] },
    {
      version: '0.1.1',
      changes: [
        { description: 'Adds a tile', type: 'enhancement' },
        { description: 'Renames a skill', type: 'breaking-change' },
      ],
    },
    { version: '0.2.0', changes: [{ description: 'Not released yet', type: 'enhancement' }] },
  ];

  it('lists the changes after the installed version up to the latest, newest first', () => {
    expect(toChanges(changelog, '0.1.0', '0.1.2')).toEqual([
      { version: '0.1.2', type: 'bugfix', description: 'Fixes the tile' },
      { version: '0.1.1', type: 'enhancement', description: 'Adds a tile' },
      { version: '0.1.1', type: 'breaking-change', description: 'Renames a skill' },
    ]);
  });

  it('lists nothing for a changelog that is not a list of versions', () => {
    expect(toChanges({ version: '0.1.1' }, '0.1.0', '0.1.2')).toEqual([]);
    expect(toChanges([{ version: 'next' }], '0.1.0', '0.1.2')).toEqual([]);
  });

  it('skips entries and changes it cannot read, and keeps the rest', () => {
    expect(
      toChanges(
        [
          null,
          { changes: [{ description: 'No version' }] },
          { version: '0.1.1' },
          { version: '0.1.2', changes: [null, { description: 'Fixes the tile', type: 'bugfix' }] },
        ],
        '0.1.0',
        '0.1.2'
      )
    ).toEqual([{ version: '0.1.2', type: 'bugfix', description: 'Fixes the tile' }]);
  });

  it('places a pre-release before its release', () => {
    expect(
      toChanges(
        [
          { version: '1.0.0', changes: [{ description: 'Released' }] },
          { version: '1.0.0-beta.1', changes: [{ description: 'Beta' }] },
        ],
        '0.9.0',
        '1.0.0'
      ).map(({ description }) => description)
    ).toEqual(['Released', 'Beta']);
  });
});

describe('PackageChangelog', () => {
  const pkg = {
    name: 'deploy_tracker_app',
    installedVersion: '0.1.0',
    latestVersion: '0.1.1',
  } as AppPackage;

  const renderWith = (get: jest.Mock) =>
    render(<PackageChangelog http={{ get } as unknown as HttpStart} pkg={pkg} />);

  it("reads the latest version's changelog.yml and lists what is new", async () => {
    const get = jest
      .fn()
      .mockResolvedValue(
        '- version: 0.1.1\n  changes:\n    - description: Adds a tile\n      type: enhancement\n'
      );
    renderWith(get);

    expect(await screen.findByText('0.1.1 · enhancement · Adds a tile')).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith(
      '/api/fleet/epm/packages/deploy_tracker_app/0.1.1/changelog.yml',
      expect.objectContaining({ version: '2023-10-31' })
    );
  });

  it('says there is no changelog when Fleet has none', async () => {
    renderWith(jest.fn().mockRejectedValue({ response: { status: 404 }, body: {} }));

    expect(await screen.findByText('This package has no changelog.')).toBeInTheDocument();
  });

  it('says there is no changelog when the package registry has none', async () => {
    renderWith(
      jest.fn().mockRejectedValue({
        response: { status: 500 },
        body: {
          statusCode: 500,
          message:
            "'404 Not Found' error response from package registry at https://epr.example/package/deploy_tracker_app/0.1.1/changelog.yml",
        },
      })
    );

    expect(await screen.findByText('This package has no changelog.')).toBeInTheDocument();
  });

  it('says why the changelog could not be read otherwise', async () => {
    renderWith(
      jest.fn().mockRejectedValue({ response: { status: 500 }, body: { message: 'Boom' } })
    );

    expect(await screen.findByText('The changelog could not be loaded: Boom')).toBeInTheDocument();
  });
});
