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
import type { HostDescriptor, RemoteApp, RemoteAppManifest } from '@kbn/platform-sdk-browser';
import { satisfies } from '@kbn/platform-sdk-browser';
import { getBundleFilePath } from '../common';
import { createPlatformSdk } from './create_sdk';
import { loadRemoteApp } from './load_remote_app';
import { IncompatibleRemoteApp, RemoteAppFailure } from './remote_app_error';

export interface MountRemoteAppOptions {
  manifest: RemoteAppManifest;
  host: HostDescriptor;
  coreStart: CoreStart;
  params: AppMountParameters;
  allowIncompatible: boolean;
  /** Injectable for tests. */
  load?: (id: string, url: string) => Promise<RemoteApp>;
}

const renderInHost = (coreStart: CoreStart, element: HTMLElement, node: React.ReactNode) => {
  const root = createRoot(element);
  root.render(coreStart.rendering.addContext(node));
  return () => root.unmount();
};

/**
 * Checks compatibility, loads the remote's bundle on first use and mounts it
 * with an SDK built from core. Every failure ends in an error page inside the
 * app rather than a broken Kibana.
 */
export async function mountRemoteApp({
  manifest,
  host,
  coreStart,
  params,
  allowIncompatible,
  load = loadRemoteApp,
}: MountRemoteAppOptions): Promise<AppUnmount> {
  const compatibility = satisfies(manifest, host);
  if (!compatibility.compatible) {
    if (!allowIncompatible) {
      return renderInHost(
        coreStart,
        params.element,
        <IncompatibleRemoteApp manifest={manifest} compatibility={compatibility} />
      );
    }
    coreStart.notifications.toasts.addWarning({
      title: i18n.translate('remoteApps.allowIncompatible.toast', {
        defaultMessage: '{title} is not compatible with this Kibana and was loaded anyway',
        values: { title: manifest.title },
      }),
    });
  }

  const showFailure = (error: Error) =>
    renderInHost(coreStart, params.element, <RemoteAppFailure manifest={manifest} error={error} />);

  let app: RemoteApp;
  try {
    const url = coreStart.http.basePath.prepend(getBundleFilePath(manifest, manifest.bundle.entry));
    app = await load(manifest.id, url);
  } catch (error) {
    return showFailure(error);
  }

  const sdk = createPlatformSdk(
    { core: coreStart, appBasePath: params.appBasePath },
    manifest.sdk.requires
  );
  try {
    return await app.mount(sdk, { element: params.element, history: params.history });
  } catch (error) {
    return showFailure(error);
  }
}
