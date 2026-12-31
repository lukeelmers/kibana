/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { None } from '../types';
import { defineModule } from '../types';

/**
 * security.authz@1
 *
 * Runtime privilege checks for the current user. Most authorization is declarative already
 * (route `security.authz` in the manifest, feature privileges); this module covers the 26 plugins
 * that check privileges in code.
 *
 * `authz.actions` builds privilege action strings (`api:foo`, `saved_object:type/get`,
 * `ui:feature/show`) synchronously. Those builders are pure string functions keyed by the Kibana
 * version, so they become a local library in the runtime (`actions.api.get('foo')`) with the
 * version from host info. No round trip.
 */

export interface PrivilegesToCheck {
  /** Kibana privilege actions, e.g. `api:fleet-read`. Build them with the local actions library. */
  kibana?: string[];
  elasticsearch?: { cluster: string[]; index: Record<string, string[]> };
}

export interface CheckPrivilegesParams {
  privileges: PrivilegesToCheck;
  /**
   * Where to check Kibana privileges. Defaults to the scope's space (`checkPrivilegesDynamically`
   * semantics: in the space when spaces is enabled, globally otherwise).
   */
  spaceIds?: string[];
  /** Ask for the global resource explicitly (`atSpaces` vs global today). */
  global?: boolean;
  /** `requireLoginAction` today. Defaults to `true`. */
  requireLoginAction?: boolean;
}

export interface CheckPrivilegesResult {
  hasAllRequested: boolean;
  username: string;
  privileges: {
    kibana: Array<{ resource?: string; privilege: string; authorized: boolean }>;
    elasticsearch: {
      cluster: Array<{ privilege: string; authorized: boolean }>;
      index: Record<string, Array<{ privilege: string; authorized: boolean }>>;
    };
  };
}

export interface SecurityAuthzHostCalls {
  /**
   * Checks privileges of the current user.
   *
   * Replaces `plugin.security.start.authz.checkPrivilegesWithRequest` (10 plugins),
   * `plugin.security.start.authz.checkPrivilegesDynamicallyWithRequest` (7 plugins),
   * `plugin.security.setup.authz.checkPrivilegesWithRequest` (3 plugins) and
   * `plugin.security.setup.authz.checkPrivilegesDynamicallyWithRequest` (2 plugins).
   */
  checkPrivileges(params: CheckPrivilegesParams): Promise<CheckPrivilegesResult>;
  /**
   * Whether Kibana authorization is enabled for the scope's request (`authz.mode.useRbacForRequest`).
   *
   * Replaces `plugin.security.start.authz.mode` (7 plugins) and `plugin.security.setup.authz.mode`
   * (4 plugins).
   */
  getMode(params: Record<string, never>): Promise<{ useRbac: boolean }>;
}

export const SECURITY_AUTHZ_MODULE = defineModule<SecurityAuthzHostCalls, None, None>({
  name: 'security.authz',
  side: 'server',
  version: '1.0',
  status: 'specified',
  kinds: ['host_calls', 'local_lib'],
  owner: '@elastic/kibana-security',
  description:
    'Privilege checks for the current user; privilege action strings as a local library.',
  contributions: {},
  hostCalls: {
    checkPrivileges: {
      summary: 'Check privileges of the current user.',
      replaces: [
        { api: 'plugin.security.start.authz.checkPrivilegesWithRequest', plugins: 10 },
        { api: 'plugin.security.start.authz.checkPrivilegesDynamicallyWithRequest', plugins: 7 },
        { api: 'plugin.security.setup.authz.checkPrivilegesWithRequest', plugins: 3 },
        { api: 'plugin.security.setup.authz.checkPrivilegesDynamicallyWithRequest', plugins: 2 },
      ],
      since: '1.0',
      scope: 'request',
    },
    getMode: {
      summary: 'Whether RBAC applies to the request.',
      replaces: [
        { api: 'plugin.security.start.authz.mode', plugins: 7 },
        { api: 'plugin.security.setup.authz.mode', plugins: 4 },
      ],
      since: '1.0',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    {
      api: 'plugin.security.start.authz.actions',
      plugins: 16,
      how: 'Local library of privilege action builders, versioned by host info kibanaVersion.',
    },
    { api: 'plugin.security.setup.authz.actions', plugins: 4, how: 'Local library.' },
    { api: 'plugin.security.start.authz', plugins: 10, how: 'The module itself.' },
    { api: 'plugin.security.setup.authz', plugins: 4, how: 'The module itself.' },
  ],
  omitted: [
    {
      api: 'plugin.security.start.authz.checkSavedObjectsPrivilegesWithRequest',
      plugins: 1,
      reason: 'Used by spaces only.',
    },
  ],
});
