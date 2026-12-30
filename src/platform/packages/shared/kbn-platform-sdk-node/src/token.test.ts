/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { createHmac } from 'crypto';
import {
  bearerToken,
  decodeTokenUnverified,
  generateSecret,
  nowInSeconds,
  signToken,
  verifyToken,
} from './token';

const secret = generateSecret();

describe('tokens', () => {
  it('round trips claims', () => {
    const token = signToken(
      {
        pluginId: 'p',
        scopeId: 's1',
        principal: { username: 'elastic', roles: ['superuser'] },
        space: 'default',
        requestId: 'r1',
      },
      secret,
      { ttlSeconds: 30 }
    );
    const claims = verifyToken(token, secret, { pluginId: 'p', scope: 'required' });
    expect(claims).toMatchObject({
      pluginId: 'p',
      scopeId: 's1',
      principal: { username: 'elastic', roles: ['superuser'] },
      space: 'default',
      requestId: 'r1',
    });
    expect(claims.exp - claims.iat).toBe(30);
  });

  it('is a standard HS256 JWS', () => {
    const token = signToken({ pluginId: 'p' }, secret);
    const [header, payload, signature] = token.split('.');
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({
      alg: 'HS256',
      typ: 'JWT',
    });
    expect(createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url')).toBe(
      signature
    );
  });

  it('rejects a bad signature', () => {
    const token = signToken({ pluginId: 'p' }, secret);
    expect(() => verifyToken(token, generateSecret(), { pluginId: 'p' })).toThrow(
      'invalid token signature'
    );
  });

  it('rejects a tampered payload', () => {
    const [h, , s] = signToken({ pluginId: 'p' }, secret).split('.');
    const forged = Buffer.from(JSON.stringify({ pluginId: 'p', iat: 1, exp: 9e9 })).toString(
      'base64url'
    );
    expect(() => verifyToken(`${h}.${forged}.${s}`, secret, { pluginId: 'p' })).toThrow(
      'invalid token signature'
    );
  });

  it('rejects tokens for another plugin', () => {
    const token = signToken({ pluginId: 'other' }, secret);
    expect(() => verifyToken(token, secret, { pluginId: 'p' })).toThrow(
      'token was issued for another plugin'
    );
  });

  it('rejects expired tokens, allowing 5 seconds of skew', () => {
    const iat = nowInSeconds() - 100;
    const token = signToken({ pluginId: 'p', iat, exp: iat + 10 }, secret);
    expect(() => verifyToken(token, secret, { pluginId: 'p' })).toThrow('token expired');
    expect(() => verifyToken(token, secret, { pluginId: 'p', now: iat + 14 })).not.toThrow();
  });

  it('enforces the scope requirement', () => {
    const plugin = signToken({ pluginId: 'p' }, secret);
    const scoped = signToken({ pluginId: 'p', scopeId: 's' }, secret);
    expect(() => verifyToken(plugin, secret, { pluginId: 'p', scope: 'required' })).toThrow(
      'a scope token is required'
    );
    expect(() => verifyToken(scoped, secret, { pluginId: 'p', scope: 'forbidden' })).toThrow(
      'a plugin token is required'
    );
  });

  it('decodes without verifying and parses bearer headers', () => {
    const token = signToken({ pluginId: 'p' }, secret);
    expect(decodeTokenUnverified(token)?.pluginId).toBe('p');
    expect(decodeTokenUnverified('nope')).toBeUndefined();
    expect(bearerToken(`Bearer ${token}`)).toBe(token);
    expect(bearerToken('Basic abc')).toBeUndefined();
    expect(bearerToken(undefined)).toBeUndefined();
  });

  it('rejects malformed tokens with unauthorized', () => {
    expect(() => verifyToken('a.b', secret, { pluginId: 'p' })).toThrow(
      expect.objectContaining({ code: 'unauthorized' })
    );
  });
});
