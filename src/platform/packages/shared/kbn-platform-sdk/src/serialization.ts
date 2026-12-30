/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { PlatformSdkError } from './errors';

/**
 * Throws if `value` would not survive a JSON round trip unchanged in meaning: functions, symbols,
 * bigints, class instances (including Date, Map, Set, Buffer, Error), non-finite numbers,
 * `undefined` array items and cycles. Object properties whose value is `undefined` are allowed
 * (they are dropped, which is how optional fields behave on the wire).
 *
 * `JSON.stringify` alone silently drops or converts these values. The in-process backend runs every
 * message through this check so that code which would break out of process breaks in dev and tests.
 */
export function assertJsonSerializable(value: unknown, what = 'value'): void {
  const seen = new Set<object>();

  const visit = (current: unknown, path: string): void => {
    switch (typeof current) {
      case 'string':
      case 'boolean':
        return;
      case 'number':
        if (!Number.isFinite(current)) {
          fail(path, `non-finite number ${current}`);
        }
        return;
      case 'undefined':
        fail(path, 'undefined');
        return;
      case 'function':
        fail(path, 'a function');
        return;
      case 'symbol':
        fail(path, 'a symbol');
        return;
      case 'bigint':
        fail(path, 'a bigint');
        return;
      case 'object':
        break;
    }
    if (current === null) {
      return;
    }
    const obj = current as object;
    if (seen.has(obj)) {
      fail(path, 'a circular reference');
    }
    seen.add(obj);
    if (Array.isArray(obj)) {
      obj.forEach((item, index) => visit(item, `${path}[${index}]`));
    } else {
      const proto = Object.getPrototypeOf(obj);
      if (proto !== Object.prototype && proto !== null) {
        fail(path, `an instance of ${obj.constructor?.name ?? 'an unknown class'}`);
      }
      for (const [key, child] of Object.entries(obj)) {
        if (child !== undefined) {
          visit(child, `${path}.${key}`);
        }
      }
    }
    seen.delete(obj);
  };

  const fail = (path: string, reason: string): never => {
    throw new PlatformSdkError(
      'internal_error',
      `${what} is not JSON-serializable: ${path} is ${reason}`
    );
  };

  visit(value, what);
}

/** Checks `value` with `assertJsonSerializable`, then returns a deep copy made through JSON. */
export function jsonRoundTrip<T>(value: T, what = 'value'): T {
  if (value === undefined) {
    return value;
  }
  assertJsonSerializable(value, what);
  return JSON.parse(JSON.stringify(value));
}
