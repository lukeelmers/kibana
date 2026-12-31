/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { defineOperation, type HostModule } from './types';

/** identity@1.0: the end user of a request scope as plain data. */
export const identityModule: HostModule = {
  name: 'identity',
  version: '1.0',
  operations: [
    defineOperation({
      operationId: 'identity_v1_getCurrentUser',
      scope: 'request',
      handler: ({ scope, services }) => {
        const user = services.coreStart().security.authc.getCurrentUser(scope.request!);
        if (!user) {
          return { user: null };
        }
        return {
          user: {
            username: user.username,
            roles: [...user.roles],
            full_name: user.full_name ?? null,
            email: user.email ?? null,
            enabled: user.enabled,
            ...(user.profile_uid ? { profile_uid: user.profile_uid } : {}),
            authentication_realm: { ...user.authentication_realm },
            lookup_realm: { ...user.lookup_realm },
            authentication_provider: {
              name: user.authentication_provider.name,
              type: user.authentication_provider.type,
            },
            authentication_type: user.authentication_type,
            ...(user.api_key ? { api_key: { id: user.api_key.id, name: user.api_key.name } } : {}),
            elastic_cloud_user: user.elastic_cloud_user,
          },
        };
      },
    }),
  ],
};
