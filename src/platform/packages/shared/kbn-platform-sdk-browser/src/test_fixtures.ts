/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { RemoteAppManifest } from './manifest';

export const createManifest = (overrides: Partial<RemoteAppManifest> = {}): RemoteAppManifest => ({
  id: 'helloRemote',
  version: '1.0.0',
  title: 'Hello remote',
  sdk: { requires: { http: 1, notifications: 1 } },
  shared: { react: '^18.2.0', '@elastic/eui': '^124.1.0' },
  app: { id: 'helloRemote', title: 'Hello remote' },
  bundle: { entry: 'bundle.js' },
  ...overrides,
});
