/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { RemoteAppManifest } from '@kbn/platform-sdk-browser';

/**
 * Read-only UI setting the server uses to inject the remote app registry into
 * the page. Browser plugins register apps synchronously during setup, and an
 * injected value is the only plugin-reachable channel that is available then.
 */
export const REGISTRY_UI_SETTING = 'remoteApps:registry';

export const BUNDLE_ROUTE_PREFIX = '/remote_apps/bundles';

/** What the server injects into the page for the browser half of the plugin. */
export interface RemoteAppsRegistry {
  /** Exact version of each shared singleton package this Kibana ships. */
  sharedVersions: Record<string, string>;
  manifests: RemoteAppManifest[];
}

/** Path (without the Kibana base path) of a file in a remote's bundle directory. */
export const getBundleFilePath = (manifest: RemoteAppManifest, file: string) =>
  `${BUNDLE_ROUTE_PREFIX}/${manifest.id}/${manifest.version}/${file}`;
