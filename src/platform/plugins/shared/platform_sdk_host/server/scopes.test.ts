/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { httpServerMock } from '@kbn/core/server/mocks';
import { ScopeStore } from './scopes';

describe('ScopeStore', () => {
  it('resolves an open scope to the original request', () => {
    const store = new ScopeStore();
    const request = httpServerMock.createKibanaRequest();
    const scope = store.openScope('p', request);
    expect(scope.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(store.getScope(scope.id, 'p').request).toBe(request);
  });

  it('refuses scopes of another plugin', () => {
    const store = new ScopeStore();
    const scope = store.openScope('p', httpServerMock.createKibanaRequest());
    expect(() => store.getScope(scope.id, 'other')).toThrow(
      expect.objectContaining({ code: 'unauthorized' })
    );
  });

  it('aborts on close and rejects later use with scope_closed', () => {
    const store = new ScopeStore();
    const scope = store.openScope('p', httpServerMock.createKibanaRequest());
    store.closeScope(scope.id);
    expect(scope.controller.signal.aborted).toBe(true);
    expect(() => store.getScope(scope.id, 'p')).toThrow(
      expect.objectContaining({ code: 'scope_closed', message: `scope ${scope.id} is closed` })
    );
    expect(() => store.getScope('never-existed', 'p')).toThrow(
      expect.objectContaining({ code: 'scope_closed', message: 'scope never-existed is unknown or closed' })
    );
    expect(store.size).toBe(0);
  });

  it('closeAll aborts every open scope', () => {
    const store = new ScopeStore();
    const a = store.openScope('p', httpServerMock.createKibanaRequest());
    const b = store.openScope('q', httpServerMock.createKibanaRequest());
    store.closeAll();
    expect(a.controller.signal.aborted && b.controller.signal.aborted).toBe(true);
    expect(store.size).toBe(0);
  });
});
