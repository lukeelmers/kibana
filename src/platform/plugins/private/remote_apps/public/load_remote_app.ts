/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { RemoteApp, RemoteAppRegistry } from '@kbn/platform-sdk-browser';
import { REMOTE_APP_REGISTRY_GLOBAL } from '@kbn/platform-sdk-browser';

const definedApps = new Map<string, RemoteApp>();
const pendingLoads = new Map<string, Promise<RemoteApp>>();
const onDefined = new Map<string, (app: RemoteApp) => void>();

const registry: RemoteAppRegistry = {
  define(id, app) {
    if (definedApps.has(id)) {
      throw new Error(`Remote app "${id}" is already defined`);
    }
    definedApps.set(id, app);
    onDefined.get(id)?.(app);
  },
};

function installRegistry() {
  const globals = window as unknown as Record<string, RemoteAppRegistry | undefined>;
  globals[REMOTE_APP_REGISTRY_GLOBAL] ??= registry;
}

function injectScript(id: string, url: string): Promise<RemoteApp> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');

    const fail = (error: Error) => {
      onDefined.delete(id);
      pendingLoads.delete(id);
      script.remove();
      reject(error);
    };

    onDefined.set(id, (app) => {
      onDefined.delete(id);
      resolve(app);
    });
    // a script runs before its load event fires, so by now the bundle has had
    // its chance to call defineRemoteApp
    script.onload = () => {
      if (!definedApps.has(id)) {
        fail(new Error(`${url} loaded but did not define remote app "${id}"`));
      }
    };
    script.onerror = () => fail(new Error(`Failed to load ${url}`));

    script.src = url;
    script.async = true;
    document.head.appendChild(script);
  });
}

/**
 * Loads a remote app bundle once and resolves with what it registered through
 * `defineRemoteApp`. A failed load can be retried.
 */
export function loadRemoteApp(id: string, url: string): Promise<RemoteApp> {
  installRegistry();

  const defined = definedApps.get(id);
  if (defined) {
    return Promise.resolve(defined);
  }

  let pending = pendingLoads.get(id);
  if (!pending) {
    pending = injectScript(id, url);
    pendingLoads.set(id, pending);
  }
  return pending;
}
