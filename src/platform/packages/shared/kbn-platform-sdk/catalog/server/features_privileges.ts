/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { LicenseType } from '../../src/modules/licensing';
import type { JsonObject, None } from '../types';
import { defineModule } from '../types';

/**
 * features.privileges@1
 *
 * Kibana and Elasticsearch features are already plain data in Kibana (`KibanaFeatureConfig` has
 * no functions), so they move into the manifest unchanged. The features plugin registers them
 * before it locks the registry at start, which is why they must be static data: the host reads
 * them from the manifest at setup without running plugin code. A plugin whose features depend on
 * runtime state (license, config) declares all of them and gates with `minimumLicense` or config
 * conditions instead.
 */

export interface FeaturePrivilegeDeclaration {
  /** Saved object types this privilege grants all and read access to. */
  savedObject: { all: string[]; read: string[] };
  ui: string[];
  api?: string[];
  app?: string[];
  catalogue?: string[];
  management?: Record<string, string[]>;
  alerting?: JsonObject;
  cases?: JsonObject;
  /** `replacedBy`, `composedOf`, `disabled` and the other keys of today's config, as data. */
  extra?: JsonObject;
}

export interface KibanaFeatureDeclaration {
  id: string;
  name: string;
  /** App category id from `DEFAULT_APP_CATEGORIES`, e.g. `management`, `observability`. */
  category: string;
  order?: number;
  app: string[];
  catalogue?: string[];
  management?: Record<string, string[]>;
  minimumLicense?: LicenseType;
  scope?: Array<'spaces' | 'security'>;
  privileges: { all: FeaturePrivilegeDeclaration; read: FeaturePrivilegeDeclaration } | null;
  /** Sub-feature privilege groups, as data. */
  subFeatures?: JsonObject[];
  reserved?: JsonObject;
  alerting?: JsonObject[];
  cases?: JsonObject[];
  deprecated?: { notice: string; replacedBy?: string[] };
}

export interface ElasticsearchFeatureDeclaration {
  id: string;
  catalogue?: string[];
  management?: Record<string, string[]>;
  privileges: Array<{
    requiredClusterPrivileges: string[];
    requiredIndexPrivileges?: Record<string, string[]>;
    requiredRoles?: string[];
    ui: string[];
  }>;
}

export interface FeaturesContributions {
  /** Owned by `features.privileges`. Extension point `features.KibanaFeature`. */
  kibanaFeatures: KibanaFeatureDeclaration[];
  /** Owned by `features.privileges`. Extension point `features.ElasticsearchFeature`. */
  elasticsearchFeatures: ElasticsearchFeatureDeclaration[];
}

export interface FeaturesHostCalls {
  /**
   * Registered Kibana features, as data.
   *
   * Replaces `plugin.features.start.getKibanaFeatures` (5 plugins) and
   * `plugin.features.setup.getKibanaFeatures` (2 plugins).
   */
  getKibanaFeatures(params: { ids?: string[] }): Promise<{ features: KibanaFeatureDeclaration[] }>;
}

export const FEATURES_PRIVILEGES_MODULE = defineModule<
  FeaturesHostCalls,
  None,
  FeaturesContributions
>({
  name: 'features.privileges',
  side: 'server',
  version: '1.0',
  status: 'specified',
  kinds: ['manifest', 'host_calls'],
  owner: '@elastic/kibana-security',
  description: 'Kibana and Elasticsearch features and privileges as manifest data.',
  contributions: {
    kibanaFeatures: {
      summary: 'Kibana feature declarations with privileges.',
      replaces: [{ api: 'plugin.features.setup.registerKibanaFeature', plugins: 43 }],
      since: '1.0',
      extensionPoint: 'features.KibanaFeature',
    },
    elasticsearchFeatures: {
      summary: 'Elasticsearch feature declarations.',
      replaces: [{ api: 'plugin.features.setup.registerElasticsearchFeature', plugins: 24 }],
      since: '1.0',
      extensionPoint: 'features.ElasticsearchFeature',
    },
  },
  hostCalls: {
    getKibanaFeatures: {
      summary: 'Registered Kibana features.',
      replaces: [
        { api: 'plugin.features.start.getKibanaFeatures', plugins: 5 },
        { api: 'plugin.features.setup.getKibanaFeatures', plugins: 2 },
      ],
      since: '1.0',
      scope: 'any',
    },
  },
  callbacks: {},
  permissions: [],
  omitted: [
    {
      api: 'plugin.features.setup.enableReportingUiCapabilities',
      plugins: 1,
      reason: 'Used by reporting only.',
    },
  ],
});
