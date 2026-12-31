/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { parseModuleVersion, type ModuleVersion } from './versions';

/**
 * Operations, fields and manifest sections added by a module minor. A plugin may only use a
 * feature when its manifest `needs` declares that minor or a later one: the host refuses the call
 * (`403 forbidden`) or the manifest (`validateManifest`) otherwise, even when the host itself serves
 * a newer minor. That keeps a plugin from depending on something it did not declare, which would
 * break it on an older Kibana that still satisfies its declared needs.
 */
export const VERSIONED_FEATURES = {
  esTaskUser: {
    module: 'elasticsearch',
    since: '1.1',
    feature: 'elasticsearch_v1_request "as": "taskUser"',
  },
  esProjectRouting: {
    module: 'elasticsearch',
    since: '1.2',
    feature: 'elasticsearch_v1_request "projectRouting"',
  },
  esSecondaryAuth: {
    module: 'elasticsearch',
    since: '1.2',
    feature: 'elasticsearch_v1_request "secondaryAuth"',
  },
  esSecurityPermission: {
    module: 'elasticsearch',
    since: '1.2',
    feature: 'the "elasticsearch.security" permission',
  },
  routeHostValidation: {
    module: 'http.routes',
    since: '1.1',
    feature: 'route "hostValidation"',
  },
  savedObjectTypeAccess: {
    module: 'savedObjects.client',
    since: '1.1',
    feature: '"savedObjectTypeAccess" and the savedObjects.readTypes/writeTypes permissions',
  },
} as const satisfies Record<string, { module: string; since: ModuleVersion; feature: string }>;

export type VersionedFeatureId = keyof typeof VERSIONED_FEATURES;

/** Whether `needs` declares the module of `feature` at its minor or later (same major). */
export function declaresFeature(
  needs: Record<string, ModuleVersion>,
  feature: VersionedFeatureId
): boolean {
  const { module, since } = VERSIONED_FEATURES[feature];
  const declared = parseModuleVersion(Object.hasOwn(needs, module) ? needs[module] : undefined);
  const required = parseModuleVersion(since)!;
  return (
    declared !== undefined && declared.major === required.major && declared.minor >= required.minor
  );
}

/** The message used when a plugin uses `feature` without declaring its minor. */
export function undeclaredFeatureMessage(
  needs: Record<string, ModuleVersion>,
  feature: VersionedFeatureId
) {
  const { module, since, feature: name } = VERSIONED_FEATURES[feature];
  const declared = Object.hasOwn(needs, module) ? needs[module] : 'nothing';
  return `${name} needs "${module}": "${since}" or later in the manifest (declared: ${declared})`;
}
