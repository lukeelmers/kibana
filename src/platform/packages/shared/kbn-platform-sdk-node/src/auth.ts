/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { createHash, randomBytes, timingSafeEqual } from 'crypto';

/**
 * Credentials of protocol 1 (see the README, "Authentication"):
 * - a per-plugin shared secret, sent as `authorization: Bearer <secret>` in both directions;
 * - opaque scope tokens, minted and resolved only by the host, echoed by the plugin in
 *   `kbn-sdk-scope`. Neither side signs or parses anything.
 */

/** Generates a shared secret or a scope token: 32 random bytes, base64url (43 characters). */
export function generateSecret() {
  return randomBytes(32).toString('base64url');
}

/**
 * Compares a presented credential with the expected one in constant time. Both sides are hashed
 * first so that the comparison does not leak the expected length either.
 */
export function credentialsMatch(presented: string | undefined, expected: string): boolean {
  if (typeof presented !== 'string' || presented.length === 0) {
    return false;
  }
  const a = createHash('sha256').update(presented, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/** Extracts the credential from an `authorization: Bearer <value>` header value. */
export function bearerValue(header: string | string[] | undefined): string | undefined {
  const value = Array.isArray(header) ? header[0] : header;
  // The scheme is case-insensitive (RFC 9110).
  const match = value ? /^bearer (.+)$/i.exec(value) : null;
  return match ? match[1] : undefined;
}

/** First value of a header that may repeat. */
export function headerValue(header: string | string[] | undefined): string | undefined {
  return Array.isArray(header) ? header[0] : header;
}
