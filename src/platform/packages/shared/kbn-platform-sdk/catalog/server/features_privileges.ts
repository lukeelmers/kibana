/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { LicenseType } from '../../src/modules/licensing';
import type { None } from '../types';
import { defineModule } from '../types';

/**
 * features.privileges@1
 *
 * Kibana and Elasticsearch features are already plain data in Kibana (`KibanaFeatureConfig` has
 * no functions), so they move into the manifest with the shapes below, typed field by field from
 * `x-pack/platform/plugins/shared/features/common/` (`kibana_feature.ts`,
 * `feature_kibana_privileges.ts`, `sub_feature.ts`). They are the RBAC contract, so they are the
 * most compatibility-sensitive data in the catalog. The features plugin registers them before it
 * locks the registry at start, which is why they must be static data: the host reads them from the
 * manifest at setup without running plugin code.
 *
 * Conditional registration. Some plugins register features only under a condition: cloudConnect
 * when not on Elastic Cloud Hosted, others by build flavor or when another plugin is available.
 * A declaration carries a `when` condition the host evaluates (proposed). Conditions on runtime
 * state beyond these stay out of scope, and those plugins keep a Kibana shell.
 *
 * Strings. `name`, `description`, `category.label`, `privilegesTooltip` and sub-feature names are
 * translated at registration today. In the manifest they are message ids with an English default,
 * resolved from the plugin's translations file (see SURFACE.md, "How to read the catalog").
 */

/** A condition the host evaluates when it reads the manifest. All set fields must match. */
export interface DeclarationCondition {
  buildFlavor?: 'traditional' | 'serverless';
  /** Elastic Cloud Hosted, from the cloud plugin's facts. */
  cloudHosted?: boolean;
  /** A config key of the plugin that must be `true`. */
  configFlag?: string;
  /** Plugins that must be enabled. */
  pluginsEnabled?: string[];
}

export type AlertingKibanaPrivilege = Array<{ ruleTypeId: string; consumers: string[] }>;

export interface FeatureKibanaPrivilegesReference {
  feature: string;
  privileges: string[];
}

export interface FeaturePrivilegeDeclaration {
  excludeFromBasePrivileges?: boolean;
  requireAllSpaces?: boolean;
  disabled?: boolean;
  management?: Record<string, string[]>;
  catalogue?: string[];
  api?: string[];
  app?: string[];
  alerting?: {
    rule?: {
      all?: AlertingKibanaPrivilege;
      read?: AlertingKibanaPrivilege;
      enable?: AlertingKibanaPrivilege;
    };
    alert?: { all?: AlertingKibanaPrivilege; read?: AlertingKibanaPrivilege };
  };
  cases?: {
    all?: string[];
    push?: string[];
    create?: string[];
    read?: string[];
    update?: string[];
    delete?: string[];
    settings?: string[];
    createComment?: string[];
    reopenCase?: string[];
    assign?: string[];
    manageTemplates?: string[];
  };
  aiIndex?: { read?: string[] };
  alerts?: { read?: boolean };
  /** Saved object types this privilege grants all and read access to. */
  savedObject: { all: string[]; read: string[] };
  ui: string[];
  composedOf?: FeatureKibanaPrivilegesReference[];
  replacedBy?:
    | FeatureKibanaPrivilegesReference[]
    | { default: FeatureKibanaPrivilegesReference[]; minimal: FeatureKibanaPrivilegesReference[] };
}

export interface SubFeaturePrivilegeDeclaration extends Omit<
  FeaturePrivilegeDeclaration,
  'replacedBy'
> {
  id: string;
  name: string;
  includeIn: 'all' | 'read' | 'none';
  minimumLicense?: LicenseType;
  replacedBy?: FeatureKibanaPrivilegesReference[];
}

export interface SubFeatureDeclaration {
  name: string;
  requireAllSpaces?: boolean;
  privilegesTooltip?: string;
  description?: string;
  privilegeGroups: Array<{
    groupType: 'mutually_exclusive' | 'independent';
    privileges: SubFeaturePrivilegeDeclaration[];
  }>;
}

export interface KibanaFeatureDeclaration {
  id: string;
  name: string;
  description?: string | null;
  /** `AppCategory` today: an id from `DEFAULT_APP_CATEGORIES` plus a translated label. */
  category: { id: string; label: string; euiIconType?: string; order?: number };
  order?: number;
  excludeFromBasePrivileges?: boolean;
  minimumLicense?: LicenseType;
  app: string[];
  management?: Record<string, string[]>;
  catalogue?: string[];
  alerting?: AlertingKibanaPrivilege;
  /** Case owners. */
  cases?: string[];
  privileges: { all: FeaturePrivilegeDeclaration; read: FeaturePrivilegeDeclaration } | null;
  subFeatures?: SubFeatureDeclaration[];
  privilegesTooltip?: string;
  reserved?: {
    description: string;
    privileges: Array<{ id: string; privilege: FeaturePrivilegeDeclaration }>;
  };
  hidden?: boolean;
  deprecated?: { notice: string; replacedBy?: string[] };
  /** Proposed. Register only when the condition matches. */
  when?: DeclarationCondition;
}

export interface ElasticsearchFeatureDeclaration {
  id: string;
  /** Proposed. Register only when the condition matches. */
  when?: DeclarationCondition;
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
