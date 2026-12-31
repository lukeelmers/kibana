/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import React from 'react';
import { defineRemoteApp } from '@kbn/platform-sdk-browser/remote';
import manifest from '../manifest.base.json';
import { App } from './app';

// `defineRemoteApp` must run synchronously while the bundle is evaluated. Passing the manifest
// types the `sdk` argument with exactly the modules declared in `needs`.
defineRemoteApp(manifest, {
  mount(sdk, { element, history }) {
    return sdk.rendering.render(<App sdk={sdk} history={history} />, element);
  },
});
