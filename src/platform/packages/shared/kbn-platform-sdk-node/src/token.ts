/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { PlatformSdkError, type SdkTokenClaims } from '@kbn/platform-sdk';

/**
 * Compact JWS tokens (HS256) for the SDK wire protocol, built on Node's crypto module.
 * PoC grade: no key rotation, no audience, no replay protection beyond short expiry.
 */

const HEADER = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));

/** Allowed clock skew when checking `iat` and `exp`, in seconds. */
const CLOCK_SKEW_SECONDS = 5;

function base64url(input: string | Buffer) {
  return Buffer.from(input).toString('base64url');
}

function sign(data: string, secret: string) {
  return createHmac('sha256', secret).update(data).digest();
}

/** Generates a new shared secret (32 random bytes, base64url). */
export function generateSecret() {
  return randomBytes(32).toString('base64url');
}

export function nowInSeconds() {
  return Math.floor(Date.now() / 1000);
}

/** Signs claims. `ttlSeconds` sets `exp` relative to `iat` unless the claims carry them. */
export function signToken(
  claims: Omit<SdkTokenClaims, 'iat' | 'exp'> & Partial<Pick<SdkTokenClaims, 'iat' | 'exp'>>,
  secret: string,
  { ttlSeconds = 60 }: { ttlSeconds?: number } = {}
): string {
  const iat = claims.iat ?? nowInSeconds();
  const exp = claims.exp ?? iat + ttlSeconds;
  const payload = base64url(JSON.stringify({ ...claims, iat, exp }));
  const signature = sign(`${HEADER}.${payload}`, secret).toString('base64url');
  return `${HEADER}.${payload}.${signature}`;
}

/** Reads claims without checking the signature. Only to select which secret to verify with. */
export function decodeTokenUnverified(token: string): Partial<SdkTokenClaims> | undefined {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return undefined;
  }
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return typeof claims === 'object' && claims !== null ? claims : undefined;
  } catch {
    return undefined;
  }
}

export interface VerifyOptions {
  /** Reject tokens issued for another plugin. */
  pluginId: string;
  /** `required`: must carry `scopeId`. `forbidden`: must not. `any`: either. */
  scope?: 'required' | 'forbidden' | 'any';
  now?: number;
}

/** Verifies signature, plugin id, expiry and scope requirement. Throws `unauthorized`. */
export function verifyToken(token: string, secret: string, options: VerifyOptions): SdkTokenClaims {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== HEADER) {
    throw new PlatformSdkError('unauthorized', 'malformed token');
  }
  const expected = sign(`${parts[0]}.${parts[1]}`, secret);
  const actual = Buffer.from(parts[2], 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new PlatformSdkError('unauthorized', 'invalid token signature');
  }
  const claims = decodeTokenUnverified(token) as SdkTokenClaims | undefined;
  if (!claims || typeof claims.iat !== 'number' || typeof claims.exp !== 'number') {
    throw new PlatformSdkError('unauthorized', 'token is missing iat or exp');
  }
  if (claims.pluginId !== options.pluginId) {
    throw new PlatformSdkError('unauthorized', 'token was issued for another plugin');
  }
  const now = options.now ?? nowInSeconds();
  if (claims.exp + CLOCK_SKEW_SECONDS < now) {
    throw new PlatformSdkError('unauthorized', 'token expired');
  }
  if (claims.iat - CLOCK_SKEW_SECONDS > now) {
    throw new PlatformSdkError('unauthorized', 'token issued in the future');
  }
  const scope = options.scope ?? 'any';
  if (scope === 'required' && !claims.scopeId) {
    throw new PlatformSdkError('unauthorized', 'a scope token is required');
  }
  if (scope === 'forbidden' && claims.scopeId) {
    throw new PlatformSdkError('unauthorized', 'a plugin token is required');
  }
  return claims;
}

/** Extracts the token from an `Authorization: Bearer <token>` header value. */
export function bearerToken(header: string | string[] | undefined): string | undefined {
  const value = Array.isArray(header) ? header[0] : header;
  if (!value || !value.startsWith('Bearer ')) {
    return undefined;
  }
  return value.slice('Bearer '.length).trim() || undefined;
}
