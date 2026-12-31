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
import { HOST_PROTOCOLS } from './host_modules';

const definedApps = new Map<string, RemoteApp<never>>();
const pendingLoads = new Map<string, Promise<RemoteApp<never>>>();

interface ScriptLoad {
  id: string;
  url: string;
  define: (app: RemoteApp<never>) => void;
  fail: (error: Error) => void;
}

/** The script elements this host created, to the remote each one may define. */
const loadingScripts = new Map<Element, ScriptLoad>();

/**
 * The registry remotes call through `defineRemoteApp`. A definition is accepted only from a
 * script this host is loading, only for the id it loads that script for, and only while that
 * script is being evaluated. So 1 bundle cannot claim another remote's id, and a definition
 * made later (asynchronously) is refused. This prevents confusing failures between remotes; it
 * is not a security boundary (any script in the page can do anything the host can).
 */
const registry: RemoteAppRegistry = Object.freeze({
  protocol: HOST_PROTOCOLS,
  define(id: string, app: RemoteApp<never>, protocol: number) {
    const script = document.currentScript;
    const load = script ? loadingScripts.get(script) : undefined;
    if (!load) {
      throw new Error(
        `Remote app "${id}" must be defined while its bundle is evaluated, by a script the Kibana remote app host loaded`
      );
    }
    if (load.id !== id) {
      const error = new Error(
        `${load.url} tried to define remote app "${id}"; it may only define "${load.id}"`
      );
      load.fail(error);
      throw error;
    }
    if (!HOST_PROTOCOLS.includes(protocol)) {
      const error = new Error(
        `Remote app "${id}" was built for protocol ${protocol}; this Kibana speaks ${HOST_PROTOCOLS.join(', ')}`
      );
      load.fail(error);
      throw error;
    }
    if (typeof app?.mount !== 'function') {
      const error = new Error(`Remote app "${id}" did not define a mount function`);
      load.fail(error);
      throw error;
    }
    load.define(app);
  },
});

/**
 * Installs the registry as a non-writable, non-configurable global. If something else already
 * owns the global, remote apps refuse to load rather than hand their definitions to it.
 */
export function installRegistry() {
  const globals = window as unknown as Record<string, unknown>;
  if (globals[REMOTE_APP_REGISTRY_GLOBAL] === registry) {
    return;
  }
  if (REMOTE_APP_REGISTRY_GLOBAL in globals) {
    throw new Error(
      `window.${REMOTE_APP_REGISTRY_GLOBAL} is already defined by another script; refusing to load remote apps`
    );
  }
  Object.defineProperty(window, REMOTE_APP_REGISTRY_GLOBAL, {
    value: registry,
    writable: false,
    configurable: false,
    enumerable: false,
  });
}

function injectScript(id: string, url: string, integrity: string): Promise<RemoteApp<never>> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    let settled = false;

    const finish = () => {
      loadingScripts.delete(script);
      pendingLoads.delete(id);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      finish();
      script.remove();
      reject(error);
    };
    const define = (app: RemoteApp<never>) => {
      if (settled) return;
      settled = true;
      finish();
      definedApps.set(id, app);
      resolve(app);
    };

    loadingScripts.set(script, { id, url, define, fail });
    // a script runs before its load event fires, so by now the bundle has had its chance to
    // call defineRemoteApp
    script.onload = () => fail(new Error(`${url} loaded but did not define remote app "${id}"`));
    script.onerror = () =>
      fail(
        new Error(
          `Failed to load ${url} (network error, or the file does not match its integrity value)`
        )
      );

    script.src = url;
    script.integrity = integrity;
    script.async = true;
    document.head.appendChild(script);
  });
}

/**
 * Loads a remote app bundle once and resolves with what it registered through
 * `defineRemoteApp`. The browser checks the file against `integrity` (sha512) before running
 * it. A failed load can be retried.
 */
export function loadRemoteApp(
  id: string,
  url: string,
  integrity: string
): Promise<RemoteApp<never>> {
  try {
    installRegistry();
  } catch (error) {
    return Promise.reject(error);
  }

  const defined = definedApps.get(id);
  if (defined) {
    return Promise.resolve(defined);
  }

  let pending = pendingLoads.get(id);
  if (!pending) {
    pending = injectScript(id, url, integrity);
    pendingLoads.set(id, pending);
  }
  return pending;
}
