/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { None } from '../types';
import { defineModule } from '../types';

/**
 * browser.registries@1: entry points other plugins show before the remote bundle loads. The
 * management sidebar and the home feature catalogue are both lists of plain entries, so they are
 * manifest data with Registry Extensions points. A management app mounts through the same mount
 * entry as an app (`browser.application`), with the section's base path.
 */

export interface ManagementAppDeclaration {
  /** Section id, e.g. `data`, `insightsAndAlerting`, `kibana`, `ingest`. */
  section: string;
  id: string;
  title: string;
  order?: number;
  keywords?: string[];
  /** Capability that must be true, e.g. `management.data.my_app`. */
  capability?: string;
}

export interface FeatureCatalogueEntryDeclaration {
  id: string;
  title: string;
  description: string;
  icon: string;
  path: string;
  showOnHomePage: boolean;
  category: 'admin' | 'data' | 'other';
  solutionId?: string;
  order?: number;
}

export interface BrowserRegistriesContributions {
  /** Extension point `management.App`. */
  managementApps: ManagementAppDeclaration[];
  /** Extension point `home.FeatureCatalogueEntry`. */
  featureCatalogue: FeatureCatalogueEntryDeclaration[];
}

export const BROWSER_REGISTRIES_MODULE = defineModule<None, None, BrowserRegistriesContributions>({
  name: 'browser.registries',
  side: 'browser',
  version: '1.0',
  status: 'specified',
  kinds: ['manifest'],
  owner: '@elastic/appex-sharedux',
  description: 'Management apps and home catalogue entries as manifest data.',
  contributions: {
    managementApps: {
      summary: 'Management section apps.',
      replaces: [{ api: 'plugin.management.setup.sections.section', plugins: 40 }],
      since: '1.0',
      extensionPoint: 'management.App',
    },
    featureCatalogue: {
      summary: 'Home feature catalogue entries.',
      replaces: [
        { api: 'plugin.home.setup.featureCatalogue.register', plugins: 34 },
        { api: 'plugin.home.setup.featureCatalogue.registerSolution', plugins: 4 },
      ],
      since: '1.0',
      extensionPoint: 'home.FeatureCatalogueEntry',
    },
  },
  hostCalls: {},
  callbacks: {},
  permissions: [],
  omitted: [
    {
      api: 'plugin.management.setup.locator',
      plugins: 7,
      reason: 'A locator object; use browser.share.locators with the management locator id.',
    },
    {
      api: 'plugin.embeddable.setup.registerEmbeddablePublicDefinition',
      plugins: 17,
      reason:
        'Embeddables render inside dashboards with shared state (unified search, time range). Needs the embeddable team to define a remote panel contract; out of 1.0.',
    },
    {
      api: 'plugin.uiActions.start.addTriggerActionAsync',
      plugins: 17,
      reason: 'UI actions run plugin code on user gestures inside other plugins; out of 1.0.',
    },
  ],
});
