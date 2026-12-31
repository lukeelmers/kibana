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
 * browser.config@1: browser config, environment, doc links and cloud facts, all delivered as data
 * in the mount context or bundled as libraries. No host calls.
 */
export const BROWSER_CONFIG_MODULE = defineModule<None, None, None>({
  name: 'browser.config',
  side: 'browser',
  version: '1.0',
  status: 'specified',
  kinds: ['local_lib'],
  owner: '@elastic/kibana-core',
  description: 'Exposed config, environment, doc links and cloud facts as mount context data.',
  contributions: {},
  hostCalls: {},
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    {
      api: 'core.setup.getStartServices',
      plugins: 131,
      how: 'No lifecycle split: the SDK object is complete at mount.',
    },
    { api: 'initContext.env.*', plugins: 54, how: 'mountContext.kibanaVersion and buildFlavor.' },
    {
      api: 'core.start.docLinks*',
      plugins: 97,
      how: 'Bundled @kbn/doc-links keyed by mountContext.kibanaVersion.',
    },
    {
      api: 'plugin.cloud.*',
      plugins: 48,
      how: 'Mount context cloud object (1.1), the same facts as server host info.',
    },
  ],
  omitted: [],
  notes: [
    'Exposed browser config (exposeToBrowser) is part of the mount context for plugins with a Kibana shell; shell-less remotes ship their own config.',
  ],
});
