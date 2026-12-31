/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { existsSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import type { Logger } from '@kbn/core/server';
import type { RemoteAppManifest } from '@kbn/platform-sdk-browser';
import { validateManifest } from '@kbn/platform-sdk-browser';

export interface LoadedRemoteApp {
  manifest: RemoteAppManifest;
  /** Absolute path of the directory holding manifest.json and the bundle files. */
  dir: string;
}

/**
 * Reads and validates the manifest in each configured directory. Invalid or
 * duplicate remotes are logged and skipped so one bad remote cannot stop Kibana.
 */
export function readRemoteApps(paths: string[], logger: Logger): LoadedRemoteApp[] {
  const apps: LoadedRemoteApp[] = [];

  for (const path of paths) {
    const dir = resolve(path);
    const skip = (reason: string) => logger.error(`Skipping remote app in [${dir}]: ${reason}`);

    let json: unknown;
    try {
      json = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    } catch (error) {
      skip(`cannot read manifest.json: ${error.message}`);
      continue;
    }

    const result = validateManifest(json);
    if (!result.valid) {
      skip(`invalid manifest.json: ${result.errors.join('; ')}`);
      continue;
    }

    const { manifest } = result;
    if (!existsSync(join(dir, manifest.bundle.entry))) {
      skip(`bundle entry [${manifest.bundle.entry}] does not exist`);
      continue;
    }
    const duplicate = apps.find(
      (app) => app.manifest.id === manifest.id || app.manifest.app.id === manifest.app.id
    );
    if (duplicate) {
      skip(
        `id [${manifest.id}] or app id [${manifest.app.id}] is already used by [${duplicate.dir}]`
      );
      continue;
    }

    logger.info(`Found remote app [${manifest.id}@${manifest.version}] in [${dir}]`);
    apps.push({ manifest, dir });
  }

  return apps;
}
