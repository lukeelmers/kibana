/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import semverGt from 'semver/functions/gt';
import semverMajor from 'semver/functions/major';
import semverMinor from 'semver/functions/minor';

/**
 * Whether an upgrade from `installed` to `latest` may be applied without asking: a newer minor or
 * patch version. A newer major version waits for someone to review it. Before 1.0.0 the minor
 * number is the major one, as semver allows breaking changes there (0.1.0 to 0.1.1 is applied,
 * 0.1.1 to 0.2.0 is not).
 */
export const isAutoApplicableUpdate = (installed: string, latest: string): boolean => {
  if (!semverGt(latest, installed)) return false;
  if (semverMajor(latest) !== semverMajor(installed)) return false;
  return semverMajor(installed) > 0 || semverMinor(latest) === semverMinor(installed);
};
