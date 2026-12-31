/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import semverSatisfies from 'semver/functions/satisfies';
import type { RemoteAppManifest } from './manifest';

/** What a host advertises to remotes. */
export interface HostDescriptor {
  /** SDK module name to every major version of it the host can provide. */
  sdk: Record<string, number[]>;
  /** Shared singleton package name to the exact version the host ships. */
  shared: Record<string, string>;
}

export interface SdkModuleMismatch {
  module: string;
  required: number;
  provided: number[];
  /**
   * - `missing`: the host does not provide the module at all
   * - `hostTooOld`: the remote needs a newer major than the host provides
   * - `remoteTooOld`: the host no longer provides the (older) major the remote needs
   */
  reason: 'missing' | 'hostTooOld' | 'remoteTooOld';
}

export interface SharedDependencyMismatch {
  name: string;
  range: string;
  /** The host's version, if the host shares the package at all. */
  provided?: string;
  /**
   * - `missing`: the host does not share the package
   * - `outOfRange`: the host's version is outside the remote's range
   */
  reason: 'missing' | 'outOfRange';
}

export interface CompatibilityResult {
  compatible: boolean;
  sdk: SdkModuleMismatch[];
  shared: SharedDependencyMismatch[];
}

/** Checks whether a remote app (described by its manifest) can run on a host. */
export function satisfies(manifest: RemoteAppManifest, host: HostDescriptor): CompatibilityResult {
  const sdk: SdkModuleMismatch[] = [];
  for (const [module, required] of Object.entries(manifest.sdk.requires)) {
    const provided = host.sdk[module] ?? [];
    if (provided.includes(required)) {
      continue;
    }
    let reason: SdkModuleMismatch['reason'] = 'missing';
    if (provided.length > 0) {
      reason = required > Math.max(...provided) ? 'hostTooOld' : 'remoteTooOld';
    }
    sdk.push({ module, required, provided, reason });
  }

  const shared: SharedDependencyMismatch[] = [];
  for (const [name, range] of Object.entries(manifest.shared)) {
    const provided = host.shared[name];
    if (provided === undefined) {
      shared.push({ name, range, reason: 'missing' });
    } else if (!semverSatisfies(provided, range, { includePrerelease: true })) {
      shared.push({ name, range, provided, reason: 'outOfRange' });
    }
  }

  return { compatible: sdk.length === 0 && shared.length === 0, sdk, shared };
}
