/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { PluginQuotas } from './quota';

describe('PluginQuotas', () => {
  const defaults = { maxInFlight: 2, ratePerSecond: 1, burst: 3 };

  it('keeps 1 bucket per plugin', () => {
    const quotas = new PluginQuotas(defaults, () => 0);
    quotas.acquire('a')();
    quotas.acquire('a')();
    quotas.acquire('a')();
    expect(() => quotas.acquire('a')).toThrow(/over its rate/);
    // Another plugin is not affected.
    expect(() => quotas.acquire('b')).not.toThrow();
  });

  it('applies per-plugin overrides over the defaults', () => {
    const quotas = new PluginQuotas(defaults, () => 0, { a: { maxInFlight: 1 } });
    expect(quotas.optionsFor('a')).toEqual({ maxInFlight: 1, ratePerSecond: 1, burst: 3 });
    expect(quotas.optionsFor('b')).toEqual(defaults);
    quotas.acquire('a');
    expect(() => quotas.acquire('a')).toThrow(/in flight \(limit 1\)/);
    quotas.acquire('b');
    expect(() => quotas.acquire('b')).not.toThrow();
  });
});
