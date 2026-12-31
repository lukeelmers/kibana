/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * licensing@1
 *
 * The license is cluster wide, small, and changes rarely. Route handlers check it on every request.
 * So the host puts a snapshot of the current license in every callback scope (no extra round trip).
 * `licensing_v1_getLicense` reads the current license in any scope, and plugins that list
 * `licensing.changed` in `manifest.events` receive the new license when it changes.
 * Inside a scope, `scope.licensing.getLicense()` returns the snapshot taken at dispatch, which matches
 * what an in-process plugin observes from `license$` at the time the handler runs.
 */

export const LICENSE_TYPES = [
  'basic',
  'standard',
  'gold',
  'platinum',
  'enterprise',
  'trial',
] as const;

export type LicenseType = (typeof LICENSE_TYPES)[number];

export type LicenseStatus = 'active' | 'invalid' | 'expired';

/** Plain data view of a license. */
export interface LicenseSnapshot {
  /** `false` when Elasticsearch did not return license information (e.g. it is unreachable). */
  isAvailable: boolean;
  /** `true` when `status === 'active'`. */
  isActive: boolean;
  type?: LicenseType;
  status?: LicenseStatus;
  uid?: string;
  expiryDateInMillis?: number;
  /** Changes whenever any license property changes. */
  signature: string;
}

export interface LicensingModule {
  getLicense(): Promise<LicenseSnapshot>;
}

/** Data of the `licensing.changed` event. */
export interface LicensingChangedEvent {
  type: 'licensing.changed';
  data: { license: LicenseSnapshot };
}

/** Body of `POST /v1/licensing@1/getLicense`. */
export type LicensingGetLicenseRequest = Record<string, never>;

export interface LicensingGetLicenseResponse {
  license: LicenseSnapshot;
}

/**
 * Local helper: `true` when the license is active and at least `minimum`.
 * Trial counts as the highest tier, as in Kibana's licensing plugin.
 */
export function isLicenseAtLeast(license: LicenseSnapshot | undefined, minimum: LicenseType) {
  if (!license || !license.isAvailable || !license.isActive || !license.type) {
    return false;
  }
  const rank: Record<LicenseType, number> = {
    basic: 0,
    standard: 1,
    gold: 2,
    platinum: 3,
    enterprise: 4,
    trial: 5,
  };
  return rank[license.type] >= rank[minimum];
}
