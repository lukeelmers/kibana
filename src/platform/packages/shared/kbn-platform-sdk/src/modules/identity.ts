/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * identity@1
 *
 * The current user of a request scope as plain data. Credentials never leave Kibana.
 */

/** The minimal identity of the end user, sent as plain data in a request scope envelope. */
export interface Principal {
  username: string;
  roles?: string[];
  profile_uid?: string;
}

/** The current user, returned by `identity_v1_getCurrentUser`. */
export interface CurrentUser {
  username: string;
  roles: string[];
  full_name?: string | null;
  email?: string | null;
  enabled: boolean;
  profile_uid?: string;
  authentication_realm: { name: string; type: string };
  lookup_realm: { name: string; type: string };
  authentication_provider: { name: string; type: string };
  authentication_type: string;
  /** Present when the request authenticated with an API key. */
  api_key?: { id: string; name: string };
  elastic_cloud_user: boolean;
}

export interface IdentityModule {
  /** Resolves to `null` when security is disabled or the request is unauthenticated. */
  getCurrentUser(): Promise<CurrentUser | null>;
}

/** Body of `POST /v1/identity@1/getCurrentUser`. Requires a request scope. */
export type IdentityGetCurrentUserRequest = Record<string, never>;

export interface IdentityGetCurrentUserResponse {
  user: CurrentUser | null;
}
