/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { Topic } from '@kbn/core/server';
import { defineTopic } from '@kbn/core/server';

/** Published once a package with auto-update on was upgraded to a newer version. */
export interface PackageUpgradedData {
  name: string;
  version: string;
  previousVersion: string;
  /** The space the package's Kibana assets were installed in first. */
  spaceId: string;
}

export type PackageUpgradedTopic = Topic<PackageUpgradedData, 'fleet.packageUpgraded'>;

export const packageUpgradedTopic = defineTopic<PackageUpgradedTopic>('fleet.packageUpgraded');
