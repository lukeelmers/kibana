/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { createRoot } from 'react-dom/client';
import { i18n } from '@kbn/i18n';
import type { CoreStart } from '@kbn/core/public';
import type {
  CapabilitiesModuleV1,
  CapabilitiesV1,
  ChromeModuleV1,
  HttpErrorV1,
  HttpModuleV1,
  HttpRequestOptionsV1,
  I18nModuleV1,
  NavigationModuleV1,
  NotificationsModuleV1,
  PlatformSdk,
  RenderingModuleV1,
  SdkModuleName,
  ThemeModuleV1,
  UiSettingsModuleV1,
} from '@kbn/platform-sdk-browser';

/**
 * The adapter between the platform SDK and Kibana core. This is the only place
 * that knows about both: remotes only see the SDK types.
 */

export interface SdkDependencies {
  core: CoreStart;
  /** Base path of the remote app being mounted. */
  appBasePath: string;
}

const toHttpError = (error: {
  message: string;
  body?: unknown;
  response?: { status: number };
}): HttpErrorV1 =>
  Object.assign(new Error(error.message), {
    name: 'HttpError',
    status: error.response?.status,
    body: error.body,
  });

const createHttpV1 = ({ core }: SdkDependencies): HttpModuleV1 => {
  const fetch = async <T>(path: string, options: HttpRequestOptionsV1 = {}): Promise<T> => {
    const { method = 'GET', query, body, headers, version } = options;
    try {
      return await core.http.fetch<T>(path, {
        method,
        query,
        headers,
        version,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      throw toHttpError(error);
    }
  };

  return {
    fetch,
    get: (path, options) => fetch(path, { ...options, method: 'GET' }),
    post: (path, body, options) => fetch(path, { ...options, method: 'POST', body }),
    prependBasePath: (path) => core.http.basePath.prepend(path),
  };
};

const createNotificationsV1 = ({ core }: SdkDependencies): NotificationsModuleV1 => {
  const { toasts } = core.notifications;
  return {
    success: ({ title, text }) => {
      toasts.addSuccess({ title, text });
    },
    warning: ({ title, text }) => {
      toasts.addWarning({ title, text });
    },
    danger: ({ title, text }) => {
      toasts.addDanger({ title, text });
    },
  };
};

const createChromeV1 = ({ core }: SdkDependencies): ChromeModuleV1 => ({
  setBreadcrumbs: (breadcrumbs) =>
    core.chrome.setBreadcrumbs(
      breadcrumbs.map(({ text, href }) => ({
        text,
        href,
        // navigate in-page instead of reloading Kibana
        onClick: href
          ? (event) => {
              event.preventDefault();
              core.application.navigateToUrl(href);
            }
          : undefined,
      }))
    ),
  setDocTitle: (title) => core.chrome.docTitle.change(title),
});

const createNavigationV1 = ({ core, appBasePath }: SdkDependencies): NavigationModuleV1 => ({
  appBasePath,
  navigateToApp: (appId, options) => core.application.navigateToApp(appId, options),
  getUrlForApp: (appId, options) => core.application.getUrlForApp(appId, options),
});

const createCapabilitiesV1 = ({ core }: SdkDependencies): CapabilitiesModuleV1 => ({
  // a deep copy, so the remote gets plain data it cannot use to mutate host state
  get: () => JSON.parse(JSON.stringify(core.application.capabilities)) as CapabilitiesV1,
});

const createUiSettingsV1 = ({ core }: SdkDependencies): UiSettingsModuleV1 => ({
  get: async <T>(key: string) =>
    core.uiSettings.isDeclared(key) ? core.uiSettings.get<T>(key) : undefined,
});

const createI18nV1 = (): I18nModuleV1 => ({
  locale: i18n.getLocale(),
});

const createThemeV1 = ({ core }: SdkDependencies): ThemeModuleV1 => ({
  get: () => {
    const { darkMode, name } = core.theme.getTheme();
    return { darkMode, name };
  },
  subscribe: (callback) => {
    const subscription = core.theme.theme$.subscribe(({ darkMode, name }) =>
      callback({ darkMode, name })
    );
    return () => subscription.unsubscribe();
  },
});

const createRenderingV1 = ({ core }: SdkDependencies): RenderingModuleV1 => ({
  render: (node, element) => {
    const root = createRoot(element);
    root.render(core.rendering.addContext(node));
    return () => root.unmount();
  },
});

type ModuleFactory = (deps: SdkDependencies) => PlatformSdk[SdkModuleName];

/** Every SDK module major version this host implements. */
const MODULE_FACTORIES: Record<SdkModuleName, Record<number, ModuleFactory>> = {
  http: { 1: createHttpV1 },
  notifications: { 1: createNotificationsV1 },
  chrome: { 1: createChromeV1 },
  navigation: { 1: createNavigationV1 },
  capabilities: { 1: createCapabilitiesV1 },
  uiSettings: { 1: createUiSettingsV1 },
  i18n: { 1: createI18nV1 },
  theme: { 1: createThemeV1 },
  rendering: { 1: createRenderingV1 },
};

/** The SDK module versions this host advertises to remotes. */
export const PROVIDED_SDK_MODULES: Record<string, number[]> = Object.fromEntries(
  Object.entries(MODULE_FACTORIES).map(([name, majors]) => [name, Object.keys(majors).map(Number)])
);

/**
 * Builds the SDK object for one remote, with exactly the module majors its
 * manifest requires. Modules the host cannot provide are left out; that only
 * happens when an incompatible remote is mounted with `allowIncompatible`.
 */
export function createPlatformSdk(
  deps: SdkDependencies,
  requires: Record<string, number>
): PlatformSdk {
  const sdk: Record<string, unknown> = {};
  for (const [name, major] of Object.entries(requires)) {
    const factory = MODULE_FACTORIES[name as SdkModuleName]?.[major];
    if (factory) {
      sdk[name] = factory(deps);
    }
  }
  return sdk as unknown as PlatformSdk;
}
