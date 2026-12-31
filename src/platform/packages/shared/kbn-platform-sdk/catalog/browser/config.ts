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
 * browser.config@1 (specified): browser config, environment, doc links and cloud facts as data.
 * The implemented browser SDK has no such module yet. The proposal is a 1.1 module with a
 * synchronous `get()` that returns `{ kibanaVersion, buildFlavor, cloud }`, the same facts as the
 * server host info, plus bundled libraries. No async host calls.
 */
export const BROWSER_CONFIG_MODULE = defineModule<None, None, None>({
  name: 'browser.config',
  side: 'browser',
  version: '1.0',
  status: 'specified',
  kinds: ['local_lib'],
  owner: '@elastic/kibana-core',
  description: 'Environment, doc links and cloud facts as synchronous data.',
  contributions: {},
  hostCalls: {},
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    {
      api: 'core.setup.getStartServices',
      plugins: 131,
      how: 'No lifecycle split: the SDK object is complete at mount (implemented).',
      status: 'implemented',
    },
    { api: 'initContext.env.*', plugins: 54, how: 'config.get() kibanaVersion and buildFlavor.' },
    {
      api: 'core.start.docLinks*',
      plugins: 97,
      how: 'Bundled @kbn/doc-links keyed by kibanaVersion.',
    },
    { api: 'plugin.cloud.setup.*', plugins: 20, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.serverless*', plugins: 16, how: 'config.get().cloud.serverless.' },
    { api: 'plugin.cloud.start.isCloudEnabled', plugins: 18, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.isServerlessEnabled', plugins: 11, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.deploymentUrl', plugins: 5, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.isInTrial', plugins: 3, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.managedOtlp.url', plugins: 3, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.getUrls', plugins: 2, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.kibanaUrl', plugins: 2, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.cloudId', plugins: 1, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.createDeploymentUrl', plugins: 1, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.createProjectUrl', plugins: 1, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.deploymentEditUrl', plugins: 1, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.deploymentId', plugins: 1, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.deploymentsUrl', plugins: 1, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.organizationUrl', plugins: 1, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.profileUrl', plugins: 1, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.projectsUrl', plugins: 1, how: 'config.get().cloud.' },
    { api: 'plugin.cloud.start.trialDaysLeft', plugins: 1, how: 'config.get().cloud.' },
  ],
  omitted: [
    {
      api: 'plugin.cloud.start.getPrivilegedUrls',
      plugins: 9,
      reason: 'An async call per user; 1.1 candidate as a host call.',
    },
    {
      api: 'plugin.cloud.start.CloudContextProvider',
      plugins: 5,
      reason: 'A React component; remotes bundle their own context.',
    },
    {
      api: 'plugin.cloud.start.fetchElasticsearchConfig',
      plugins: 3,
      reason: 'An async fetch; 1.1 candidate as a host call.',
    },
  ],
  notes: [
    'Exposed browser config (exposeToBrowser) needs a Kibana shell; shell-less remotes ship their own config.',
  ],
});
