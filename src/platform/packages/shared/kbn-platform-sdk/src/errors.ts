/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * Error codes used in the structured error envelope, in both directions.
 * Receivers treat an unknown code as `internal_error`, so a code can be added without a protocol
 * change (`rate_limited` was added this way). Removing or redefining a code is a protocol change.
 */
export const SDK_ERROR_CODES = [
  /** The request body or parameters are invalid. */
  'bad_request',
  /** Credentials are missing or wrong (secret, or scope token). Always the message `unauthorized`. */
  'unauthorized',
  /** The caller is authenticated but may not perform the call (module not in `needs`, missing permission). */
  'forbidden',
  /** The operation, route id or resource does not exist. */
  'not_found',
  /** The capability exists but not here: its owner is disabled, or it needs a request scope. */
  'not_available',
  /** The scope the call refers to was closed (the callback returned or was aborted). */
  'scope_closed',
  /** The call was aborted by the caller. */
  'aborted',
  /** The call did not complete in time. */
  'timeout',
  /** The plugin and the host do not share a protocol version or module versions, or config changed. */
  'incompatible',
  /** The plugin is registered but its process is not ready (starting, restarting, failed). */
  'unavailable',
  /** A dependency of the host (e.g. Elasticsearch) failed at the transport level. */
  'upstream_error',
  /** The plugin sent more host calls than its quota allows. Retry after `details.retryAfterMs`. */
  'rate_limited',
  /** Anything else. */
  'internal_error',
] as const;

export type SdkErrorCode = (typeof SDK_ERROR_CODES)[number];

/** Default HTTP status for each error code. */
export const SDK_ERROR_STATUS: Record<SdkErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  not_available: 403,
  scope_closed: 410,
  aborted: 499,
  timeout: 504,
  incompatible: 503,
  unavailable: 503,
  upstream_error: 502,
  rate_limited: 429,
  internal_error: 500,
};

/**
 * The structured error, as it appears on the wire inside `{ "error": ... }`.
 */
export interface SdkErrorBody {
  code: SdkErrorCode;
  message: string;
  /** HTTP status the error maps to. Defaults to `SDK_ERROR_STATUS[code]`. */
  statusCode?: number;
  /** Extra JSON data. Must not contain secrets or credentials. */
  details?: Record<string, unknown>;
  /** Only populated in development mode. */
  stack?: string;
}

/** The error envelope: every non-2xx SDK response body has this shape. */
export interface SdkErrorEnvelope {
  error: SdkErrorBody;
}

/**
 * Local error class used by SDK implementations to raise an envelope.
 * Instances never cross the boundary. Use `toEnvelope()` to serialize.
 */
export class PlatformSdkError extends Error {
  public readonly code: SdkErrorCode;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: SdkErrorCode,
    message: string,
    options: { statusCode?: number; details?: Record<string, unknown> } = {}
  ) {
    super(message);
    this.name = 'PlatformSdkError';
    this.code = code;
    this.statusCode = options.statusCode ?? SDK_ERROR_STATUS[code];
    this.details = options.details;
  }

  toEnvelope({ includeStack = false }: { includeStack?: boolean } = {}): SdkErrorEnvelope {
    return toErrorEnvelope(this, { includeStack });
  }
}

/** Converts any thrown value into an error envelope. */
export function toErrorEnvelope(
  error: unknown,
  { includeStack = false }: { includeStack?: boolean } = {}
): SdkErrorEnvelope {
  if (error instanceof PlatformSdkError) {
    return {
      error: {
        code: error.code,
        message: error.message,
        statusCode: error.statusCode,
        ...(error.details ? { details: error.details } : {}),
        ...(includeStack && error.stack ? { stack: error.stack } : {}),
      },
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error ? error.stack : undefined;
  return {
    error: {
      code: 'internal_error',
      message,
      statusCode: SDK_ERROR_STATUS.internal_error,
      ...(includeStack && stack ? { stack } : {}),
    },
  };
}

export function isErrorEnvelope(value: unknown): value is SdkErrorEnvelope {
  if (typeof value !== 'object' || value === null || !('error' in value)) {
    return false;
  }
  const inner = (value as { error: unknown }).error;
  return (
    typeof inner === 'object' &&
    inner !== null &&
    typeof (inner as SdkErrorBody).code === 'string' &&
    typeof (inner as SdkErrorBody).message === 'string'
  );
}

/** Rebuilds a local error from an envelope received over the wire. */
export function fromErrorEnvelope(envelope: SdkErrorEnvelope): PlatformSdkError {
  const code = (SDK_ERROR_CODES as readonly string[]).includes(envelope.error.code)
    ? envelope.error.code
    : 'internal_error';
  return new PlatformSdkError(code, envelope.error.message, {
    statusCode: envelope.error.statusCode,
    details: envelope.error.details,
  });
}
