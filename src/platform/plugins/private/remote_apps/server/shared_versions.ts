/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { kibanaPackageJson } from '@kbn/repo-info';
import { SHARED_DEPENDENCIES } from '@kbn/platform-sdk-browser';

/**
 * Exact versions of the shared singleton packages this Kibana ships. Kibana
 * pins exact dependency versions, so package.json is what the host bundles
 * were built from.
 */
export function getSharedVersions(): Record<string, string> {
  const versions: Record<string, string> = {};
  for (const name of Object.keys(SHARED_DEPENDENCIES)) {
    const version = kibanaPackageJson.dependencies[name];
    if (version) {
      versions[name] = version;
    }
  }
  return versions;
}
