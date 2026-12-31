/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { Readiness } from './types';

describe('Readiness', () => {
  it('waits for the first start only, then fails fast while reconnecting', async () => {
    const readiness = new Readiness();
    readiness.set('starting');
    const first = readiness.wait(10_000);
    readiness.set('ready');
    await expect(first).resolves.toBeUndefined();

    readiness.set('starting', 'connection lost');
    const started = Date.now();
    await expect(readiness.wait(10_000)).rejects.toMatchObject({
      code: 'unavailable',
      message: 'plugin is reconnecting: connection lost',
      details: { delivered: false, state: 'reconnecting' },
    });
    expect(Date.now() - started).toBeLessThan(100);

    readiness.set('ready');
    await expect(readiness.wait(10_000)).resolves.toBeUndefined();
  });

  it('times out the first start', async () => {
    const readiness = new Readiness();
    readiness.set('starting');
    await expect(readiness.wait(10)).rejects.toMatchObject({ code: 'unavailable' });
  });
});
