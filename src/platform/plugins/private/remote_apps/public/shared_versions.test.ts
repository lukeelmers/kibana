/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import React from 'react';
import { SHARED_DEPENDENCIES } from '@kbn/platform-sdk-browser';
import Fs from 'fs';
import Path from 'path';
import { getSharedVersions } from './shared_versions';

const rootPackage = JSON.parse(
  Fs.readFileSync(Path.resolve(__dirname, '../../../../../../package.json'), 'utf8')
);

describe('getSharedVersions', () => {
  it('describes every package in the shared dependency allowlist, and nothing else', () => {
    expect(Object.keys(getSharedVersions()).sort()).toEqual(
      Object.keys(SHARED_DEPENDENCIES).sort()
    );
  });

  it('reports the versions Kibana ships', () => {
    const versions = getSharedVersions();
    expect(versions.react).toBe(React.version);
    for (const [name, version] of Object.entries(versions)) {
      expect(rootPackage.dependencies[name]).toBe(version);
    }
  });
});
