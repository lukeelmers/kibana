/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { SavedObjectsErrorHelpers } from '@kbn/core/server';
import { PlatformSdkError } from '@kbn/platform-sdk';
import { toBoom } from './contract_client';

const thrown = (status: number, code?: string, object?: { type: string; id?: string }) =>
  new PlatformSdkError('internal_error', 'from the plugin', {
    details: { status, ...(code ? { code } : {}), ...(object ? { object } : {}) },
  });

describe('toBoom', () => {
  it('keeps the status and message of an error the method threw', () => {
    const boom = toBoom(thrown(418));
    expect(boom.output.statusCode).toBe(418);
    expect(boom.message).toBe('from the plugin');
  });

  it("rebuilds core's decorated saved objects errors, so the helpers recognize them", () => {
    const notFound = toBoom(thrown(404, 'notFound', { type: 'thing', id: '1' }));
    expect(SavedObjectsErrorHelpers.isNotFoundError(notFound)).toBe(true);
    expect(notFound.message).toBe('Saved object [thing/1] not found');
    expect(SavedObjectsErrorHelpers.isConflictError(toBoom(thrown(409, 'conflict')))).toBe(true);
    expect(SavedObjectsErrorHelpers.isForbiddenError(toBoom(thrown(403, 'forbidden')))).toBe(true);
    expect(SavedObjectsErrorHelpers.isNotAuthorizedError(toBoom(thrown(401, 'forbidden')))).toBe(
      true
    );
    expect(SavedObjectsErrorHelpers.isBadRequestError(toBoom(thrown(400, 'badRequest')))).toBe(
      true
    );
    expect(
      SavedObjectsErrorHelpers.isBadRequestError(
        toBoom(thrown(400, 'unsupportedType', { type: 'x' }))
      )
    ).toBe(true);
    expect(
      SavedObjectsErrorHelpers.isTooManyRequestsError(toBoom(thrown(429, 'tooManyRequests')))
    ).toBe(true);
    expect(
      SavedObjectsErrorHelpers.isRequestEntityTooLargeError(toBoom(thrown(413, 'entityTooLarge')))
    ).toBe(true);
    expect(SavedObjectsErrorHelpers.isEsUnavailableError(toBoom(thrown(503, 'unavailable')))).toBe(
      true
    );
    expect(SavedObjectsErrorHelpers.isGeneralError(toBoom(thrown(500, 'general')))).toBe(true);
    expect(toBoom(thrown(409, 'conflict')).output.statusCode).toBe(409);
  });

  it('gives SDK failures their status and code', () => {
    const boom = toBoom(
      new PlatformSdkError('incompatible', 'refused', { details: { reason: 'x' } })
    );
    expect(boom.output.statusCode).toBe(503);
    expect(boom.data).toEqual({ code: 'incompatible', details: { reason: 'x' } });
  });
});
