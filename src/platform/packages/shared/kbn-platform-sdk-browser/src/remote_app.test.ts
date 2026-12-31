/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { defineRemoteApp, REMOTE_APP_PROTOCOL, REMOTE_APP_REGISTRY_GLOBAL } from './remote_app';

describe('defineRemoteApp', () => {
  const globals = window as unknown as Record<string, unknown>;
  afterEach(() => {
    delete globals[REMOTE_APP_REGISTRY_GLOBAL];
  });

  it('registers the app under the manifest id with the protocol it was built for', () => {
    const define = jest.fn();
    globals[REMOTE_APP_REGISTRY_GLOBAL] = { protocol: [1], define };
    const app = { mount: () => () => {} };

    defineRemoteApp({ id: 'helloRemote', needs: { http: '1.0' } }, app);

    expect(define).toHaveBeenCalledWith('helloRemote', app, REMOTE_APP_PROTOCOL);
  });

  it('explains that bundles must be loaded by the host', () => {
    expect(() => defineRemoteApp({ id: 'x', needs: {} }, { mount: () => () => {} })).toThrow(
      'Cannot define remote app "x": window.__kbnRemoteApps__ is missing.'
    );
  });
});
