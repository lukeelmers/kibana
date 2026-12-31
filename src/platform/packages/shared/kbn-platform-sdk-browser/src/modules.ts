/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { ReactNode } from 'react';
import type { ModuleVersion } from './versions';

/**
 * The SDK is a set of capability modules. Each module has a name and a version
 * `"<major>.<minor>"`. A remote app declares the versions it was built against in
 * its manifest (`needs`) and the host hands it exactly those modules at mount time.
 *
 * Rules for every module:
 * - methods take and return plain data or promises of plain data
 * - no Observables, no class instances, nothing from Kibana core
 * - the only exception is `rendering`, which has to accept a React node
 *
 * Lifetime: the SDK object is created for 1 mount. When the remote unmounts, the host
 * revokes it: synchronous methods throw and asynchronous ones reject with a
 * `PlatformSdkError` whose code is `scope_closed`, theme subscriptions are closed,
 * roots created with `rendering.render` are unmounted and http calls in flight are aborted.
 */

/**
 * The version of each module that the types in this package describe. A remote that uses a
 * member added in a later minor must declare that minor in `needs`.
 */
export const SDK_MODULE_VERSIONS = Object.freeze({
  http: '1.0',
  notifications: '1.0',
  chrome: '1.0',
  navigation: '1.0',
  capabilities: '1.0',
  uiSettings: '1.0',
  i18n: '1.0',
  theme: '1.0',
  rendering: '1.0',
} as const satisfies Record<string, ModuleVersion>);

/** Names of the SDK modules defined by this package. */
export type SdkModuleName = keyof typeof SDK_MODULE_VERSIONS;

// ---------------------------------------------------------------------------
// http@1
// ---------------------------------------------------------------------------

export type HttpMethodV1 = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';

export interface HttpRequestOptionsV1 {
  method?: HttpMethodV1;
  /** Query string parameters. `undefined` values are dropped. */
  query?: Record<string, string | number | boolean | undefined>;
  /** Request body. Serialized as JSON. */
  body?: unknown;
  /**
   * Extra request headers. Only `accept` and `content-type` are allowed; anything else rejects
   * with `bad_request`. The host adds the headers Kibana needs itself.
   */
  headers?: Record<string, string>;
  /** Value for the `elastic-api-version` header, for versioned Kibana routes. */
  version?: string;
}

export interface HttpModuleV1 {
  /**
   * Calls a Kibana route. `path` is relative to the Kibana base path
   * (e.g. `/api/status`); the host adds the base path. Resolves with the
   * parsed JSON response body. Rejects with a `PlatformSdkError`: `code` from
   * the HTTP status (`not_found`, `forbidden`, ...), `statusCode`, and the
   * parsed body in `details.body`. Calls still in flight when the remote
   * unmounts are aborted and reject with `scope_closed`.
   */
  fetch<T = unknown>(path: string, options?: HttpRequestOptionsV1): Promise<T>;
  get<T = unknown>(
    path: string,
    options?: Omit<HttpRequestOptionsV1, 'method' | 'body'>
  ): Promise<T>;
  post<T = unknown>(
    path: string,
    body?: unknown,
    options?: Omit<HttpRequestOptionsV1, 'method' | 'body'>
  ): Promise<T>;
  /** Prefixes a path with the Kibana base path, e.g. for links or images. */
  prependBasePath(path: string): string;
}

// ---------------------------------------------------------------------------
// notifications@1
// ---------------------------------------------------------------------------

export interface ToastV1 {
  title: string;
  text?: string;
}

export interface NotificationsModuleV1 {
  success(toast: ToastV1): void;
  warning(toast: ToastV1): void;
  danger(toast: ToastV1): void;
}

// ---------------------------------------------------------------------------
// chrome@1
// ---------------------------------------------------------------------------

export interface BreadcrumbV1 {
  text: string;
  /**
   * Full URL path of the breadcrumb (use `navigation.getUrlForApp`). The host
   * navigates in-page when the breadcrumb is clicked.
   */
  href?: string;
}

export interface ChromeModuleV1 {
  setBreadcrumbs(breadcrumbs: BreadcrumbV1[]): void;
  setDocTitle(title: string): void;
}

// ---------------------------------------------------------------------------
// navigation@1
// ---------------------------------------------------------------------------

export interface NavigationModuleV1 {
  /** The base path of the remote app itself, e.g. `/s/my-space/app/helloRemote`. */
  appBasePath: string;
  navigateToApp(appId: string, options?: { path?: string }): Promise<void>;
  getUrlForApp(appId: string, options?: { path?: string; absolute?: boolean }): string;
}

// ---------------------------------------------------------------------------
// capabilities@1
// ---------------------------------------------------------------------------

export type CapabilitiesV1 = Record<string, Record<string, boolean | Record<string, boolean>>>;

export interface CapabilitiesModuleV1 {
  /** A snapshot of the current user's capabilities. */
  get(): CapabilitiesV1;
}

// ---------------------------------------------------------------------------
// uiSettings@1
// ---------------------------------------------------------------------------

export interface UiSettingsModuleV1 {
  /**
   * Resolves with the current value of an advanced setting. Only keys listed in the
   * manifest's `uiSettings` are readable; any other key resolves with `undefined`.
   */
  get<T = unknown>(key: string): Promise<T | undefined>;
}

// ---------------------------------------------------------------------------
// i18n@1
// ---------------------------------------------------------------------------

export interface I18nModuleV1 {
  /** The locale Kibana is rendered in, e.g. `en` or `ja-JP`. Translating strings is up to the remote. */
  locale: string;
}

// ---------------------------------------------------------------------------
// theme@1
// ---------------------------------------------------------------------------

export interface ThemeV1 {
  darkMode: boolean;
  /** Name of the EUI theme, e.g. `borealis`. */
  name: string;
}

export interface ThemeModuleV1 {
  get(): ThemeV1;
  /**
   * Calls `callback` with the current theme right away and again whenever it
   * changes. Returns an unsubscribe function.
   */
  subscribe(callback: (theme: ThemeV1) => void): () => void;
}

// ---------------------------------------------------------------------------
// rendering@1
// ---------------------------------------------------------------------------

export interface RenderingModuleV1 {
  /**
   * Renders a React node into `element`, wrapped in the host's context
   * providers (EUI theme, i18n, error boundaries). Returns an unmount function.
   *
   * Known exception to the plain-data rule: the node is a live React object,
   * so the remote and the host must share the same React instance (see the
   * shared dependency allowlist).
   */
  render(node: ReactNode, element: HTMLElement): () => void;
}

// ---------------------------------------------------------------------------
// The SDK object
// ---------------------------------------------------------------------------

/** Every module this package describes, by name. */
export interface SdkModules {
  http: HttpModuleV1;
  notifications: NotificationsModuleV1;
  chrome: ChromeModuleV1;
  navigation: NavigationModuleV1;
  capabilities: CapabilitiesModuleV1;
  uiSettings: UiSettingsModuleV1;
  i18n: I18nModuleV1;
  theme: ThemeModuleV1;
  rendering: RenderingModuleV1;
}

/**
 * The SDK object a remote gets for the `needs` it declared: exactly those modules, typed as
 * present, and nothing else. Use it with the manifest the remote imports:
 *
 * ```ts
 * import manifest from './manifest.json';
 * type Sdk = PlatformSdkFor<typeof manifest.needs>;
 * ```
 */
export type PlatformSdkFor<Needs> = {
  readonly [Name in Extract<keyof Needs, SdkModuleName>]: SdkModules[Name];
};

/**
 * The SDK object when the needs are not known statically. Every module may be absent, so a
 * remote has to check before using one.
 */
export type PlatformSdk = Partial<SdkModules>;
