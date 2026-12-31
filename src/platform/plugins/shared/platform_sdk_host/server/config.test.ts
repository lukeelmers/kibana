/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { configSchema, isLoopback } from './config';

const secret = 'x'.repeat(32);

describe('platformSdkHost config', () => {
  it.each(['127.0.0.1', '127.1.2.3', 'localhost', '::1', '[::1]'])('%s is loopback', (host) => {
    expect(isLoopback(host)).toBe(true);
  });

  it.each(['10.0.0.1', '127.evil.example', '0.0.0.0', 'kibana.example'])(
    '%s is not loopback',
    (host) => {
      expect(isLoopback(host)).toBe(false);
    }
  );

  it('binds the host API to loopback only', () => {
    expect(configSchema.validate({}).hostApi).toMatchObject({ host: '127.0.0.1', port: 0 });
    expect(() => configSchema.validate({ hostApi: { host: '0.0.0.0' } })).toThrow(
      'must be a loopback address'
    );
  });

  it('accepts plain http for url placement only on loopback', () => {
    expect(() =>
      configSchema.validate({ placement: { p: { url: 'http://127.0.0.1:4000', secret } } })
    ).not.toThrow();
    expect(() =>
      configSchema.validate({ placement: { p: { url: 'https://plugins.example', secret } } })
    ).not.toThrow();
    expect(() =>
      configSchema.validate({ placement: { p: { url: 'http://plugins.example', secret } } })
    ).toThrow(/must use https/);
  });

  it('requires a strong secret and known permissions for remotes', () => {
    const remote = { manifestPath: '/m.json', url: 'http://127.0.0.1:4000', secret };
    expect(configSchema.validate({ remotes: [remote] }).remotes[0].allowPermissions).toEqual([]);
    expect(() => configSchema.validate({ remotes: [{ ...remote, secret: 'short' }] })).toThrow();
    expect(() =>
      configSchema.validate({
        remotes: [{ ...remote, allowPermissions: ['elasticsearch.superuser'] }],
      })
    ).toThrow(/unknown permission/);
  });

  it('defaults deadlines and limits', () => {
    const config = configSchema.validate({});
    expect(config.callbackTimeout.asSeconds()).toBe(120);
    expect(config.maxScopeLifetime.asMinutes()).toBe(10);
    expect(config.hostApi.maxBodyBytes.getValueInBytes()).toBe(1024 * 1024);
  });
});
