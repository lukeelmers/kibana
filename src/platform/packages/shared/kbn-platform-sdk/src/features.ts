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
 * A feature introduced at `since` (`"<major>.<minor>"`). It stays available in every later minor of
 * that major and in every later major from `<major>.0`, unless that major is listed in
 * `removedInMajors` (a major that dropped it) or `sinceByMajor` names another minor for it (a
 * major that brought it back later). That way serving 2 majors side by side never needs the table
 * to be copied per major.
 */
export interface VersionedFeature {
  module: string;
  since: ModuleVersion;
  feature: string;
  removedInMajors?: readonly number[];
  sinceByMajor?: Readonly<Record<number, ModuleVersion>>;
}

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
} as const satisfies Record<string, VersionedFeature>;

export type VersionedFeatureId = keyof typeof VERSIONED_FEATURES;

/**
 * The first version of `major` that has `feature`, or undefined when that major does not have it.
 * Exported for tests and for hosts with their own feature tables.
 */
export function featureSince(
  definition: VersionedFeature,
  major: number
): ModuleVersion | undefined {
  if (definition.removedInMajors?.includes(major)) return undefined;
  const override = definition.sinceByMajor?.[major];
  if (override !== undefined) return override;
  const first = parseModuleVersion(definition.since)!;
  if (major < first.major) return undefined;
  return major === first.major ? definition.since : `${major}.0`;
}

/**
 * Whether `needs` declares the module of `feature` at a version that has it: the same major as
 * `since` at that minor or later, or a later major that kept the feature (see `VersionedFeature`).
 */
export function declaresFeature(
  needs: Record<string, ModuleVersion>,
  feature: VersionedFeatureId
): boolean {
  const definition: VersionedFeature = VERSIONED_FEATURES[feature];
  const declared = parseModuleVersion(
    Object.hasOwn(needs, definition.module) ? needs[definition.module] : undefined
  );
  if (declared === undefined) return false;
  const since = parseModuleVersion(featureSince(definition, declared.major));
  return since !== undefined && declared.minor >= since.minor;
}

/** The message used when a plugin uses `feature` without declaring its minor. */
export function undeclaredFeatureMessage(
  needs: Record<string, ModuleVersion>,
  feature: VersionedFeatureId
) {
  const definition: VersionedFeature = VERSIONED_FEATURES[feature];
  const { module, feature: name } = definition;
  const declared = Object.hasOwn(needs, module) ? needs[module] : undefined;
  const major = parseModuleVersion(declared)?.major;
  const since = major !== undefined ? featureSince(definition, major) : definition.since;
  if (since === undefined) {
    return `${name} is not part of "${module}" major ${major} (declared: ${declared})`;
  }
  return `${name} needs "${module}": "${since}" or later in the manifest (declared: ${
    declared ?? 'nothing'
  })`;
}
