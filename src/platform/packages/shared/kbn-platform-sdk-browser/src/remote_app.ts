/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { History } from 'history';
import type { PlatformSdk } from './modules';

/**
 * Live objects the host hands to a remote at mount time. These cannot be plain
 * data, so they are kept out of the SDK modules and listed here explicitly.
 */
export interface RemoteAppMountParams {
  /** The DOM element the remote renders into. */
  element: HTMLElement;
  /**
   * A history (v4 API) scoped to the remote app's base path, for client-side
   * routing with react-router v5. Paths are relative to the app.
   */
  history: History;
}

/** Function returned by `mount` that tears the app down. */
export type RemoteAppUnmount = () => void;

/** What a remote bundle registers with the host. */
export interface RemoteApp {
  mount(
    sdk: PlatformSdk,
    params: RemoteAppMountParams
  ): RemoteAppUnmount | Promise<RemoteAppUnmount>;
}

/** The registry the host installs on `window` before it loads remote bundles. */
export interface RemoteAppRegistry {
  define(id: string, app: RemoteApp): void;
}

/** Name of the global that holds the {@link RemoteAppRegistry}. */
export const REMOTE_APP_REGISTRY_GLOBAL = '__kbnRemoteApps__';

/**
 * Called by a remote bundle when it is evaluated. `id` must match the `id` in
 * the remote's manifest.
 */
export function defineRemoteApp(id: string, app: RemoteApp): void {
  const registry = (window as unknown as Record<string, RemoteAppRegistry | undefined>)[
    REMOTE_APP_REGISTRY_GLOBAL
  ];
  if (!registry) {
    throw new Error(
      `Cannot define remote app "${id}": window.${REMOTE_APP_REGISTRY_GLOBAL} is missing. ` +
        'Remote app bundles must be loaded by the Kibana remote app host.'
    );
  }
  registry.define(id, app);
}
