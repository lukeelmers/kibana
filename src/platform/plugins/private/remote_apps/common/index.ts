/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * UI setting the server uses to hand the remote app registry to the browser. Browser plugins
 * register apps synchronously during setup, and settings are delivered with the page, so this is
 * the only plugin-reachable channel that is available then.
 *
 * It is not a writable store. The browser reads only the value the server registered (the
 * setting's default) and ignores any stored user value. The server's schema refuses every value
 * other than the registered one, so writes through the settings API fail, and stored values that
 * got in another way (saved object import) are dropped when settings are read.
 */
export const REGISTRY_UI_SETTING = 'remoteApps:registry';

export const BUNDLE_ROUTE_PREFIX = '/remote_apps/bundles';

/** A remote as the server hands it to the browser. */
export interface RegisteredRemote {
  /** The remote's manifest. The browser validates it again before using it. */
  manifest: unknown;
  /** Hash of the remote's files, part of every file URL so URLs change whenever content does. */
  buildId: string;
}

/** What the server hands to the browser half of the plugin. */
export interface RemoteAppsRegistry {
  remotes: RegisteredRemote[];
  /** Ids of remotes the operator allows to mount even when they are incompatible. */
  allowIncompatible: string[];
}

/** 16 hex characters. */
export const BUILD_ID_PATTERN = /^[0-9a-f]{16}$/;

/**
 * Path (without the Kibana base path) of a file of a remote. `file` must be a validated
 * manifest file name (a plain file name, no separators).
 */
export const getBundleFilePath = (
  remote: { id: string; version: string },
  buildId: string,
  file: string
) =>
  `${BUNDLE_ROUTE_PREFIX}/${encodeURIComponent(remote.id)}/${encodeURIComponent(
    remote.version
  )}/${buildId}/${encodeURIComponent(file)}`;
