/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import {
  fromErrorEnvelope,
  jsonRoundTrip,
  toErrorEnvelope,
  type HostOperationId,
  type HostOperationTypes,
} from '@kbn/platform-sdk';
import type { HostCallOptions, HostTransport } from '@kbn/platform-sdk-node';
import type { HostApiDispatcher } from '../host_api/dispatcher';

/**
 * Runs an error through the envelope and back, so in-process callers see exactly the error a remote
 * caller would see (code, message, status), and nothing else.
 */
export async function asOverTheWire<T>(fn: () => Promise<T>, what: string): Promise<T> {
  let result: T;
  try {
    result = await fn();
  } catch (error) {
    throw fromErrorEnvelope(jsonRoundTrip(toErrorEnvelope(error), `${what} error`));
  }
  return jsonRoundTrip(result, `${what} response`);
}

/**
 * Host transport for the in-process runtime: calls the dispatcher directly, with the same
 * credentials an HTTP call carries and every message checked and copied through JSON.
 */
export class InProcessHostTransport implements HostTransport {
  constructor(
    private readonly dispatcher: HostApiDispatcher,
    private readonly secret: string
  ) {}

  call<K extends HostOperationId>(
    operationId: K,
    body: HostOperationTypes[K]['request'],
    { scopeToken, signal }: HostCallOptions
  ): Promise<HostOperationTypes[K]['response']> {
    return asOverTheWire(
      () =>
        this.dispatcher.dispatch(
          operationId,
          jsonRoundTrip(body, `${operationId} request`),
          { secret: this.secret, scopeToken },
          signal
        ),
      operationId
    );
  }
}
