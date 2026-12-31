/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { httpServerMock } from '@kbn/core/server/mocks';
import { ScopeStore, type OpenScopeOptions } from './scopes';

const request = (overrides: Partial<OpenScopeOptions> = {}): OpenScopeOptions => ({
  pluginId: 'p',
  kind: 'request',
  request: httpServerMock.createKibanaRequest(),
  lifetimeMs: 60_000,
  maxBodyBytes: 1024,
  ...overrides,
});

describe('ScopeStore', () => {
  afterEach(() => jest.useRealTimers());

  it('resolves an open scope by its opaque token to the original request', () => {
    const store = new ScopeStore();
    const options = request();
    const scope = store.openScope(options);
    expect(scope.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(scope.id).toMatch(/^[0-9a-f]{16}$/);
    const lookup = store.lookup(scope.token);
    expect(lookup.state === 'open' && lookup.scope.request).toBe(options.request);
  });

  it('does not resolve the scope id, an unknown token or no token', () => {
    const store = new ScopeStore();
    const scope = store.openScope(request());
    expect(store.lookup(scope.id)).toEqual({ state: 'unknown' });
    expect(store.lookup('never-existed')).toEqual({ state: 'unknown' });
    expect(store.lookup(undefined)).toEqual({ state: 'unknown' });
  });

  it('refuses a request scope without a request, and opens background scopes without one', () => {
    const store = new ScopeStore();
    expect(() => store.openScope(request({ request: undefined }))).toThrow(/needs a KibanaRequest/);
    const scope = store.openScope(request({ kind: 'background', request: undefined }));
    expect(scope.request).toBeUndefined();
  });

  it('aborts on close and remembers the token as closed', () => {
    const store = new ScopeStore();
    const scope = store.openScope(request());
    store.closeScope(scope);
    store.closeScope(scope);
    expect(scope.controller.signal.aborted).toBe(true);
    expect(store.lookup(scope.token)).toEqual({ state: 'closed', pluginId: 'p' });
    expect(store.size).toBe(0);
  });

  it('closes a scope at its maximum lifetime', () => {
    jest.useFakeTimers();
    const store = new ScopeStore();
    const scope = store.openScope(request({ lifetimeMs: 1000 }));
    expect(scope.deadline).toBe(Date.now() + 1000);
    jest.advanceTimersByTime(999);
    expect(store.lookup(scope.token).state).toBe('open');
    jest.advanceTimersByTime(1);
    expect(store.lookup(scope.token).state).toBe('closed');
    expect(scope.controller.signal.aborted).toBe(true);
  });

  it('closeAll aborts every open scope', () => {
    const store = new ScopeStore();
    const a = store.openScope(request());
    const b = store.openScope(request({ pluginId: 'q' }));
    store.closeAll();
    expect(a.controller.signal.aborted && b.controller.signal.aborted).toBe(true);
    expect(store.size).toBe(0);
  });
});
