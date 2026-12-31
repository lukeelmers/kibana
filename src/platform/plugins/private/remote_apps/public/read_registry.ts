/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { IUiSettingsClient } from '@kbn/core/public';
import type { RemoteAppManifest } from '@kbn/platform-sdk-browser';
import { validateManifest } from '@kbn/platform-sdk-browser';
import { BUILD_ID_PATTERN, REGISTRY_UI_SETTING } from '../common';

export interface ValidatedRemote {
  manifest: RemoteAppManifest;
  buildId: string;
  allowIncompatible: boolean;
}

type Log = (message: string) => void;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Reads the remotes the server registered, failing closed:
 * - only the value the server registered for the setting (its default) is read; a stored user
 *   value is never used (and is reported, since the server refuses to store one)
 * - every manifest is validated again with the same validator the server uses; an invalid one
 *   is skipped, and a malformed registry registers nothing
 */
export function readRegistry(
  uiSettings: IUiSettingsClient,
  logError: Log = (message) => {
    // eslint-disable-next-line no-console
    console.error(message);
  }
): ValidatedRemote[] {
  const entry = uiSettings.getAll()[REGISTRY_UI_SETTING] as
    | { value?: unknown; userValue?: unknown }
    | undefined;
  if (!entry) {
    return [];
  }
  if (entry.userValue !== undefined) {
    logError(
      `[remoteApps] ignoring a stored value for ${REGISTRY_UI_SETTING}; only the value set by the Kibana server is used`
    );
  }

  const registry = entry.value;
  if (
    !isRecord(registry) ||
    !Array.isArray(registry.remotes) ||
    !Array.isArray(registry.allowIncompatible) ||
    !registry.allowIncompatible.every((id) => typeof id === 'string')
  ) {
    if (registry !== undefined) {
      logError(`[remoteApps] ${REGISTRY_UI_SETTING} is malformed; no remote apps are registered`);
    }
    return [];
  }

  const remotes: ValidatedRemote[] = [];
  for (const remote of registry.remotes) {
    const manifest = isRecord(remote) ? remote.manifest : undefined;
    const buildId = isRecord(remote) ? remote.buildId : undefined;
    const problems = validateManifest(manifest);
    if (typeof buildId !== 'string' || !BUILD_ID_PATTERN.test(buildId)) {
      problems.push('buildId must be 16 hex characters');
    }
    if (problems.length > 0) {
      logError(`[remoteApps] skipping an invalid remote app: ${problems.join('; ')}`);
      continue;
    }
    const valid = manifest as RemoteAppManifest;
    remotes.push({
      manifest: valid,
      buildId: buildId as string,
      allowIncompatible: (registry.allowIncompatible as string[]).includes(valid.id),
    });
  }
  return remotes;
}
