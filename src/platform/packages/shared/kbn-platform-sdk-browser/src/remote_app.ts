/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { PlatformSdkFor } from './modules';

/**
 * Version of the entry contract: the registry global, `define`, the mount parameters and the
 * manifest shape. Same meaning as the server SDK's `protocol`. A remote's manifest declares it,
 * and the host refuses a remote whose protocol it does not speak.
 */
export const REMOTE_APP_PROTOCOL = 1;

export type RemoteAppHistoryAction = 'PUSH' | 'POP' | 'REPLACE';

export interface RemoteAppLocation {
  pathname: string;
  search: string;
  hash: string;
  state: unknown;
  key?: string;
}

/**
 * The history object a remote gets, scoped to its app (paths are relative to the app). This is
 * the SDK's own type, part of protocol 1, so a change to Kibana's router does not silently
 * change what remotes receive. Its members match the history v4 API, so it can be handed to
 * react-router v5; a remote using another router adapts it.
 */
export interface RemoteAppHistory {
  readonly length: number;
  readonly action: RemoteAppHistoryAction;
  readonly location: RemoteAppLocation;
  push(path: string, state?: unknown): void;
  replace(path: string, state?: unknown): void;
  go(n: number): void;
  goBack(): void;
  goForward(): void;
  block(prompt?: unknown): () => void;
  listen(
    listener: (location: RemoteAppLocation, action: RemoteAppHistoryAction) => void
  ): () => void;
  createHref(location: Partial<RemoteAppLocation>): string;
}

/**
 * Live objects the host hands to a remote at mount time. These cannot be plain data, so they
 * are kept out of the SDK modules and listed here explicitly.
 */
export interface RemoteAppMountParams {
  /** The DOM element the remote renders into. */
  element: HTMLElement;
  /** History scoped to the remote app's base path. */
  history: RemoteAppHistory;
}

/** Function returned by `mount` that tears the app down. */
export type RemoteAppUnmount = () => void;

/** What a remote bundle registers with the host. `Needs` is the manifest's `needs`. */
export interface RemoteApp<Needs = Record<string, string>> {
  /** Must return (or resolve with) a function that unmounts the app. */
  mount(
    sdk: PlatformSdkFor<Needs>,
    params: RemoteAppMountParams
  ): RemoteAppUnmount | Promise<RemoteAppUnmount>;
}

/** The registry the host installs on `window` before it loads remote bundles. */
export interface RemoteAppRegistry {
  /** Entry contract versions the host speaks. */
  readonly protocol: readonly number[];
  /**
   * Registers a remote. Only the id the host is loading the current script for is accepted, and
   * only while that script is being evaluated (synchronously).
   */
  define(id: string, app: RemoteApp<never>, protocol: number): void;
}

/** Name of the global that holds the {@link RemoteAppRegistry}. */
export const REMOTE_APP_REGISTRY_GLOBAL = '__kbnRemoteApps__';

/**
 * Called by a remote bundle when it is evaluated, with the manifest it was built with (only `id`
 * and `needs` are used; `needs` types the SDK object `mount` receives).
 *
 * Must run synchronously while the bundle script is evaluated: the host binds each definition
 * to the script it is loading, and refuses a definition made later or for another id.
 */
export function defineRemoteApp<Needs>(
  manifest: { id: string; needs: Needs },
  app: RemoteApp<Needs>
): void {
  const registry = (window as unknown as Record<string, RemoteAppRegistry | undefined>)[
    REMOTE_APP_REGISTRY_GLOBAL
  ];
  if (!registry) {
    throw new Error(
      `Cannot define remote app "${manifest.id}": window.${REMOTE_APP_REGISTRY_GLOBAL} is missing. ` +
        'Remote app bundles must be loaded by the Kibana remote app host.'
    );
  }
  registry.define(manifest.id, app as unknown as RemoteApp<never>, REMOTE_APP_PROTOCOL);
}
