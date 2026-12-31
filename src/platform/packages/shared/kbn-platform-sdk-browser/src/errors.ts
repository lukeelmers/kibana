/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * Error codes, a subset of the server platform SDK's list with the same meanings. Remotes switch
 * on `code`, never on `message`.
 */
export const SDK_ERROR_CODES = [
  /** The call's arguments are invalid (e.g. a request header that is not allowed). */
  'bad_request',
  /** Kibana answered 401. */
  'unauthorized',
  /** Kibana answered 403. */
  'forbidden',
  /** Kibana answered 404. */
  'not_found',
  /** The capability exists but not for this remote (e.g. a setting it did not declare). */
  'not_available',
  /** The SDK instance was revoked because the remote unmounted. */
  'scope_closed',
  /** The call did not complete in time. */
  'timeout',
  /** The remote and the host do not share a protocol, module versions or shared packages. */
  'incompatible',
  /** Kibana could not be reached (network error). */
  'upstream_error',
  /** Anything else, including 5xx answers from Kibana. */
  'internal_error',
] as const;

export type SdkErrorCode = (typeof SDK_ERROR_CODES)[number];

/** What every SDK call rejects (or throws) with. Plain data apart from being an `Error`. */
export class PlatformSdkError extends Error {
  public readonly code: SdkErrorCode;
  /** HTTP status, when the error comes from an HTTP answer. */
  public readonly statusCode?: number;
  /** Extra JSON data, e.g. `{ body }` for http errors. */
  public readonly details?: Record<string, unknown>;

  constructor(
    code: SdkErrorCode,
    message: string,
    options: { statusCode?: number; details?: Record<string, unknown> } = {}
  ) {
    super(message);
    this.name = 'PlatformSdkError';
    this.code = code;
    this.statusCode = options.statusCode;
    this.details = options.details;
  }
}

/** Maps an HTTP status from Kibana to an error code. */
export function codeForStatus(status: number | undefined): SdkErrorCode {
  if (status === undefined) return 'upstream_error';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 408 || status === 504) return 'timeout';
  if (status >= 400 && status < 500) return 'bad_request';
  return 'internal_error';
}
