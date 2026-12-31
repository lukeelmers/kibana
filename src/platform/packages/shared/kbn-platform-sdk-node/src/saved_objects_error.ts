/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { SavedObjectsError } from '@kbn/platform-sdk';

/**
 * A saved objects outcome that is not a success (`{ error }` on the wire). `code` says what
 * happened; `statusCode` and `message` are those Kibana's saved objects client produced.
 */
export class SavedObjectsClientError extends Error {
  public readonly code: SavedObjectsError['code'];
  public readonly statusCode: number;
  public readonly error: string;

  constructor(
    public readonly savedObjectsError: SavedObjectsError,
    /** The object the call was about, when it was about 1 object. */
    public readonly object?: { type: string; id?: string }
  ) {
    super(savedObjectsError.message);
    this.name = 'SavedObjectsClientError';
    this.code = savedObjectsError.code;
    this.statusCode = savedObjectsError.statusCode;
    this.error = savedObjectsError.error;
  }
}
