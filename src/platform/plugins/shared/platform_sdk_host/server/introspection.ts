/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { ReservedPrivilegesSet, type IRouter } from '@kbn/core/server';
import type { HostDescriptor, SdkErrorBody } from '@kbn/platform-sdk';
import type { RegisteredPlugin } from './registered_plugin';

/** Path of the operator route that lists every SDK plugin and its state. */
export const INTROSPECTION_PATH = '/internal/platform_sdk/plugins';

/**
 * A manifest Kibana refused (unreadable, invalid, not negotiated, a rule broken). Nothing of it is
 * registered; its routes answer `error` where they collide with nothing.
 */
export interface RefusedManifest {
  id?: string;
  /** Where it was read from. Only the operator sees it (logs, this route). */
  source: string;
  problems: string[];
  hash?: string;
  reason?: 'invalid_manifest' | 'incompatible';
  /** What its routes and contract calls answer. */
  error?: SdkErrorBody;
}

export interface IntrospectionData {
  host: HostDescriptor;
  plugins: RegisteredPlugin[];
  refused: RefusedManifest[];
}

/** The introspection body for 1 plugin. Holds no secret and no config. */
export function describePlugin(plugin: RegisteredPlugin) {
  const { state, since, message, lastError } = plugin.state;
  return {
    id: plugin.id,
    version: plugin.manifest.version,
    placement: plugin.placement.mode,
    manifest: { source: plugin.manifestSource, hash: plugin.manifestHash },
    state,
    since,
    message,
    ...(lastError ? { lastError } : {}),
    needs: plugin.manifest.needs,
    negotiated: plugin.negotiation.ok ? plugin.negotiation.modules : null,
    ...(plugin.manifestProblems.length > 0 ? { problems: plugin.manifestProblems } : {}),
  };
}

/**
 * `GET /internal/platform_sdk/plugins`, for operators (superuser): every SDK plugin with its
 * placement, the manifest Kibana loaded (source and hash), its state, the module versions it
 * negotiated and its last error; and the manifests refused before registration.
 */
export function registerIntrospectionRoute(router: IRouter, get: () => IntrospectionData) {
  router.get(
    {
      path: INTROSPECTION_PATH,
      security: { authz: { requiredPrivileges: [ReservedPrivilegesSet.superuser] } },
      options: { access: 'internal' },
      validate: false,
    },
    async (_context, _request, response) => {
      const { host, plugins, refused } = get();
      return response.ok({
        body: {
          host: {
            protocol: host.protocol,
            modules: host.modules,
            kibanaVersion: host.info.kibanaVersion,
          },
          plugins: plugins.map(describePlugin),
          refused,
        },
      });
    }
  );
}
