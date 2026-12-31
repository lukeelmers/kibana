/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { ReactNode } from 'react';

/**
 * The SDK is a set of capability modules. Each module has a name and an integer
 * major version. A remote app declares the majors it needs in its manifest
 * (`sdk.requires`) and the host hands it exactly those majors at mount time.
 *
 * Rules for every module:
 * - methods take and return plain data or promises of plain data
 * - no Observables, no class instances, nothing from Kibana core
 * - the only exception is `rendering`, which has to accept a React node
 */

/** Names of the SDK modules defined by this package. */
export type SdkModuleName =
  | 'http'
  | 'notifications'
  | 'chrome'
  | 'navigation'
  | 'capabilities'
  | 'uiSettings'
  | 'i18n'
  | 'theme'
  | 'rendering';

/** The major version of each module that this version of the package describes. */
export const SDK_MODULE_VERSIONS: Readonly<Record<SdkModuleName, number>> = Object.freeze({
  http: 1,
  notifications: 1,
  chrome: 1,
  navigation: 1,
  capabilities: 1,
  uiSettings: 1,
  i18n: 1,
  theme: 1,
  rendering: 1,
});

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
  headers?: Record<string, string>;
  /** Value for the `elastic-api-version` header, for versioned Kibana routes. */
  version?: string;
}

/** Rejection value of every http@1 call that fails. */
export interface HttpErrorV1 extends Error {
  /** HTTP status code, if a response was received. */
  status?: number;
  /** Parsed response body, if any. */
  body?: unknown;
}

export interface HttpModuleV1 {
  /**
   * Calls a Kibana route. `path` is relative to the Kibana base path
   * (e.g. `/api/status`); the host adds the base path. Resolves with the
   * parsed JSON response body.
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
  /** Resolves with the current value of an advanced setting, or `undefined` if it is unknown. */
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

/**
 * The SDK object passed to a remote app's `mount`. Only the modules listed in
 * the manifest's `sdk.requires` are guaranteed to be present.
 */
export interface PlatformSdk {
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
