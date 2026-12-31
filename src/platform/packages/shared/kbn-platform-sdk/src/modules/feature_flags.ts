/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * featureFlags@1
 *
 * Flags a plugin reads are declared in `manifest.contributes.featureFlags` with their type and
 * fallback. Evaluation happens in Kibana (its feature flags service and provider); the plugin gets
 * plain values:
 * - `featureFlags_v1_getValue` evaluates a declared flag now, in any scope.
 * - Plugins that list `featureFlags.changed` in `manifest.events` receive the new value of a declared
 *   flag when it changes (Kibana's `get*Value$` observables, de-duplicated). Like every event this is
 *   best effort: a plugin that was not ready misses it, so read the current value in `start`.
 * Flags that are not declared are refused with `403 forbidden`.
 */

export type FeatureFlagType = 'boolean' | 'string' | 'number';

export type FeatureFlagValue = boolean | string | number;

/** Entry of `manifest.contributes.featureFlags`. Owned by `featureFlags`. */
export interface FeatureFlagDeclaration {
  key: string;
  type: FeatureFlagType;
  /** Returned when the flag cannot be evaluated. Must match `type`. */
  fallback: FeatureFlagValue;
}

/** Body of `POST /v1/featureFlags@1/getValue`. */
export interface FeatureFlagsGetValueRequest {
  key: string;
}

export interface FeatureFlagsGetValueResponse {
  key: string;
  value: FeatureFlagValue;
}

/** Data of the `featureFlags.changed` event. */
export interface FeatureFlagsChangedEvent {
  type: 'featureFlags.changed';
  data: { key: string; value: FeatureFlagValue };
}
