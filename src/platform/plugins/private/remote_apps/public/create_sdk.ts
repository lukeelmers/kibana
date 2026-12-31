/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { createRoot, type Root } from 'react-dom/client';
import { i18n } from '@kbn/i18n';
import type { CoreStart } from '@kbn/core/public';
import type {
  CapabilitiesModuleV1,
  CapabilitiesV1,
  ChromeModuleV1,
  HttpModuleV1,
  HttpRequestOptionsV1,
  I18nModuleV1,
  ModuleVersion,
  NavigationModuleV1,
  NotificationsModuleV1,
  PlatformSdk,
  RenderingModuleV1,
  SdkModules,
  ThemeModuleV1,
  UiSettingsModuleV1,
} from '@kbn/platform-sdk-browser';
import { PlatformSdkError, codeForStatus } from '@kbn/platform-sdk-browser';

/**
 * The adapter between the platform SDK and Kibana core. This is the only place that knows about
 * both: remotes only see the SDK types.
 */

export interface SdkDependencies {
  core: CoreStart;
  /** Id of the remote being mounted, for error messages. */
  remoteId: string;
  /** Base path of the remote app being mounted. */
  appBasePath: string;
  /** Advanced settings keys the remote declared in its manifest. */
  uiSettings: readonly string[];
}

/**
 * The lifetime of 1 SDK instance (1 mount). Revoking it makes every method fail with
 * `scope_closed`, closes subscriptions, unmounts roots and aborts http calls in flight.
 */
class SdkLifetime {
  private revoked = false;
  private readonly cleanups = new Set<() => void>();
  private readonly controller = new AbortController();

  constructor(private readonly remoteId: string) {}

  public get signal() {
    return this.controller.signal;
  }

  public closedError() {
    return new PlatformSdkError(
      'scope_closed',
      `The SDK of remote app "${this.remoteId}" was revoked when the app unmounted`
    );
  }

  /** Wraps a synchronous method: throws `scope_closed` after revocation. */
  public sync<Args extends unknown[], Result>(fn: (...args: Args) => Result) {
    return (...args: Args): Result => {
      if (this.revoked) throw this.closedError();
      return fn(...args);
    };
  }

  /** Wraps an asynchronous method: rejects with `scope_closed` after revocation. */
  public async<Args extends unknown[], Result>(fn: (...args: Args) => Promise<Result>) {
    return async (...args: Args): Promise<Result> => {
      if (this.revoked) throw this.closedError();
      return fn(...args);
    };
  }

  /** Runs `cleanup` on revocation, unless the returned function is called first. */
  public track(cleanup: () => void) {
    let done = false;
    const once = () => {
      if (done) return;
      done = true;
      this.cleanups.delete(once);
      cleanup();
    };
    this.cleanups.add(once);
    return once;
  }

  public get isRevoked() {
    return this.revoked;
  }

  public revoke() {
    if (this.revoked) return;
    this.revoked = true;
    this.controller.abort();
    for (const cleanup of [...this.cleanups]) {
      try {
        cleanup();
      } catch {
        // a failing cleanup must not stop the others
      }
    }
  }
}

type Factory<Name extends keyof SdkModules> = (
  deps: SdkDependencies,
  lifetime: SdkLifetime
) => SdkModules[Name];

const ALLOWED_REQUEST_HEADERS = new Set(['accept', 'content-type']);

const createHttpV1: Factory<'http'> = ({ core }, lifetime) => {
  const fetch = lifetime.async(
    async <T>(path: string, options: HttpRequestOptionsV1 = {}): Promise<T> => {
      const { method = 'GET', query, body, headers, version } = options;
      for (const name of Object.keys(headers ?? {})) {
        if (!ALLOWED_REQUEST_HEADERS.has(name.toLowerCase())) {
          throw new PlatformSdkError('bad_request', `Request header "${name}" is not allowed`);
        }
      }
      try {
        return await core.http.fetch<T>(path, {
          method,
          query,
          headers,
          version,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: lifetime.signal,
        });
      } catch (error) {
        if (lifetime.isRevoked) throw lifetime.closedError();
        const status: number | undefined = error?.response?.status;
        throw new PlatformSdkError(codeForStatus(status), error?.message ?? String(error), {
          statusCode: status,
          details: error?.body === undefined ? undefined : { body: error.body },
        });
      }
    }
  );

  return {
    fetch,
    get: (path, options) => fetch(path, { ...options, method: 'GET' }),
    post: (path, body, options) => fetch(path, { ...options, method: 'POST', body }),
    prependBasePath: lifetime.sync((path: string) => core.http.basePath.prepend(path)),
  } as HttpModuleV1;
};

const createNotificationsV1: Factory<'notifications'> = ({ core }, lifetime) => {
  const { toasts } = core.notifications;
  return {
    success: lifetime.sync(({ title, text }) => {
      toasts.addSuccess({ title, text });
    }),
    warning: lifetime.sync(({ title, text }) => {
      toasts.addWarning({ title, text });
    }),
    danger: lifetime.sync(({ title, text }) => {
      toasts.addDanger({ title, text });
    }),
  } as NotificationsModuleV1;
};

const createChromeV1: Factory<'chrome'> = ({ core }, lifetime) =>
  ({
    setBreadcrumbs: lifetime.sync((breadcrumbs: Array<{ text: string; href?: string }>) =>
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
      )
    ),
    setDocTitle: lifetime.sync((title: string) => core.chrome.docTitle.change(title)),
  }) as ChromeModuleV1;

const createNavigationV1: Factory<'navigation'> = ({ core, appBasePath }, lifetime) =>
  ({
    appBasePath,
    navigateToApp: lifetime.async((appId: string, options?: { path?: string }) =>
      core.application.navigateToApp(appId, options)
    ),
    getUrlForApp: lifetime.sync((appId: string, options?: { path?: string; absolute?: boolean }) =>
      core.application.getUrlForApp(appId, options)
    ),
  }) as NavigationModuleV1;

const createCapabilitiesV1: Factory<'capabilities'> = ({ core }, lifetime) =>
  ({
    // a deep copy, so the remote gets plain data it cannot use to mutate host state
    get: lifetime.sync(
      () => JSON.parse(JSON.stringify(core.application.capabilities)) as CapabilitiesV1
    ),
  }) as CapabilitiesModuleV1;

const createUiSettingsV1: Factory<'uiSettings'> = ({ core, uiSettings }, lifetime) =>
  ({
    get: lifetime.async(async (key: string) =>
      uiSettings.includes(key) && core.uiSettings.isDeclared(key)
        ? core.uiSettings.get(key)
        : undefined
    ),
  }) as UiSettingsModuleV1;

const createI18nV1: Factory<'i18n'> = () =>
  ({
    locale: i18n.getLocale(),
  }) as I18nModuleV1;

const createThemeV1: Factory<'theme'> = ({ core }, lifetime) =>
  ({
    get: lifetime.sync(() => {
      const { darkMode, name } = core.theme.getTheme();
      return { darkMode, name };
    }),
    subscribe: lifetime.sync((callback: (theme: { darkMode: boolean; name: string }) => void) => {
      const subscription = core.theme.theme$.subscribe(({ darkMode, name }) =>
        callback({ darkMode, name })
      );
      return lifetime.track(() => subscription.unsubscribe());
    }),
  }) as ThemeModuleV1;

const createRenderingV1: Factory<'rendering'> = ({ core }, lifetime) =>
  ({
    render: lifetime.sync((node: React.ReactNode, element: HTMLElement) => {
      const root: Root = createRoot(element);
      root.render(core.rendering.addContext(node));
      return lifetime.track(() => root.unmount());
    }),
  }) as RenderingModuleV1;

/** Every SDK module version this host implements. Keys of the inner maps are module versions. */
export const MODULE_FACTORIES: {
  [Name in keyof SdkModules]: Record<ModuleVersion, Factory<Name>>;
} = {
  http: { '1.0': createHttpV1 },
  notifications: { '1.0': createNotificationsV1 },
  chrome: { '1.0': createChromeV1 },
  navigation: { '1.0': createNavigationV1 },
  capabilities: { '1.0': createCapabilitiesV1 },
  uiSettings: { '1.0': createUiSettingsV1 },
  i18n: { '1.0': createI18nV1 },
  theme: { '1.0': createThemeV1 },
  rendering: { '1.0': createRenderingV1 },
};

export interface RevocablePlatformSdk {
  sdk: PlatformSdk;
  /** Makes the SDK unusable. Idempotent. */
  revoke: () => void;
}

/**
 * Builds the SDK object for 1 mount of 1 remote, with exactly the modules negotiation matched
 * (module name to the served version). Lookups use own keys only. Modules the host cannot
 * provide are left out; that only happens when an incompatible remote is mounted with
 * `allowIncompatible`.
 */
export function createPlatformSdk(
  deps: SdkDependencies,
  modules: Record<string, ModuleVersion>
): RevocablePlatformSdk {
  const lifetime = new SdkLifetime(deps.remoteId);
  const sdk: Record<string, unknown> = {};
  for (const [name, version] of Object.entries(modules)) {
    const versions = Object.hasOwn(MODULE_FACTORIES, name)
      ? (MODULE_FACTORIES as Record<string, Record<string, Factory<keyof SdkModules>>>)[name]
      : undefined;
    const factory = versions && Object.hasOwn(versions, version) ? versions[version] : undefined;
    if (factory) {
      sdk[name] = Object.freeze(factory(deps, lifetime));
    }
  }
  return { sdk: Object.freeze(sdk) as PlatformSdk, revoke: () => lifetime.revoke() };
}
