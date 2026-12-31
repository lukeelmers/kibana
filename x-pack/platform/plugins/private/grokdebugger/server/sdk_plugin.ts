/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { definePlugin } from '@kbn/platform-sdk-node';
import { KibanaFramework } from './lib/kibana_framework';
import { manifest } from './manifest';
import { registerGrokdebuggerRoutes } from './routes/api/grokdebugger';

/** The Grok Debugger server side, written against the platform SDK only. */
export const grokdebuggerPlugin = definePlugin({
  manifest,
  setup() {
    const framework = new KibanaFramework();
    registerGrokdebuggerRoutes(framework);
    return { routes: framework.routes };
  },
});
