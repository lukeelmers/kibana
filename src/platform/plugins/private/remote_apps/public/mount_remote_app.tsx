/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import React from 'react';
import { createRoot } from 'react-dom/client';
import { i18n } from '@kbn/i18n';
import type { AppMountParameters, AppUnmount, CoreStart } from '@kbn/core/public';
import type {
  HostDescriptor,
  RemoteApp,
  RemoteAppHistory,
  RemoteAppManifest,
} from '@kbn/platform-sdk-browser';
import { negotiate } from '@kbn/platform-sdk-browser';
import { getBundleFilePath } from '../common';
import { createPlatformSdk } from './create_sdk';
import { HOST_PROTOCOLS, HOST_SDK_MODULES } from './host_modules';
import { loadRemoteApp } from './load_remote_app';
import { getSharedVersions } from './shared_versions';
import { IncompatibleRemoteApp, RemoteAppFailure } from './remote_app_error';

export interface MountRemoteAppOptions {
  manifest: RemoteAppManifest;
  buildId: string;
  coreStart: CoreStart;
  params: AppMountParameters;
  allowIncompatible: boolean;
  /** Injectable for tests. */
  load?: (id: string, url: string, integrity: string) => Promise<RemoteApp<never>>;
  /** Injectable for tests. */
  getHost?: () => HostDescriptor;
}

export const getHostDescriptor = (): HostDescriptor => ({
  protocol: [...HOST_PROTOCOLS],
  modules: Object.fromEntries(
    Object.entries(HOST_SDK_MODULES).map(([name, versions]) => [name, [...versions]])
  ),
  shared: getSharedVersions(),
});

const toError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));

/**
 * Checks compatibility, loads the remote's bundle on first use and mounts it with an SDK built
 * from core for this mount only. Every step runs inside 1 guard: any failure (including a throw
 * from negotiation or the SDK factory, a mount that throws after rendering, or a mount that does
 * not return an unmount function) revokes the SDK, clears the element and renders an error page
 * inside the app rather than breaking Kibana.
 */
export async function mountRemoteApp({
  manifest,
  buildId,
  coreStart,
  params,
  allowIncompatible,
  load = loadRemoteApp,
  getHost = getHostDescriptor,
}: MountRemoteAppOptions): Promise<AppUnmount> {
  const { element } = params;
  let revoke = () => {};

  const renderPage = (node: React.ReactNode): AppUnmount => {
    revoke();
    element.replaceChildren();
    coreStart.chrome.setBreadcrumbs([{ text: manifest.contributes.app.title }]);
    const root = createRoot(element);
    root.render(coreStart.rendering.addContext(node));
    return () => root.unmount();
  };

  try {
    const negotiation = negotiate(manifest, getHost());
    if (!negotiation.ok) {
      if (!allowIncompatible) {
        return renderPage(
          <IncompatibleRemoteApp manifest={manifest} reasons={negotiation.reasons} />
        );
      }
      coreStart.notifications.toasts.addWarning({
        title: i18n.translate('remoteApps.allowIncompatible.toast', {
          defaultMessage: '{title} is not compatible with this Kibana and was loaded anyway',
          values: { title: manifest.title },
        }),
        text: negotiation.reasons.join('\n'),
      });
    }

    const { entry, files } = manifest.bundle;
    // the server base path without the space prefix, so every space shares 1 cached copy
    const url = `${coreStart.http.basePath.serverBasePath}${getBundleFilePath(
      manifest,
      buildId,
      entry
    )}`;
    const app = await load(manifest.id, url, files[entry]);

    const sdk = createPlatformSdk(
      {
        core: coreStart,
        remoteId: manifest.id,
        appBasePath: params.appBasePath,
        uiSettings: manifest.uiSettings ?? [],
      },
      negotiation.modules
    );
    revoke = sdk.revoke;

    const unmount: unknown = await app.mount(sdk.sdk as never, {
      element,
      history: params.history as unknown as RemoteAppHistory,
    });
    if (typeof unmount !== 'function') {
      throw new Error(`mount() of remote app "${manifest.id}" did not return an unmount function`);
    }
    return () => {
      try {
        unmount();
      } finally {
        sdk.revoke();
      }
    };
  } catch (error) {
    return renderPage(<RemoteAppFailure manifest={manifest} error={toError(error)} />);
  }
}
