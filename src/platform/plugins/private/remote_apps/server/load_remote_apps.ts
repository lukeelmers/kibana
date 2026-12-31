/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { createHash } from 'crypto';
import { readFileSync, realpathSync, statSync } from 'fs';
import { extname, join, sep } from 'path';
import type { Logger } from '@kbn/core/server';
import type { RemoteAppManifest } from '@kbn/platform-sdk-browser';
import { validateManifest } from '@kbn/platform-sdk-browser';

/** The only content types the bundle route serves, by extension (the manifest schema allows no others). */
export const CONTENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
});

/** Largest total size of a remote's files. They are held in memory. */
export const MAX_REMOTE_BYTES = 32 * 1024 * 1024;

export interface RemoteFile {
  body: Buffer;
  contentType: string;
}

export interface LoadedRemoteApp {
  manifest: RemoteAppManifest;
  /** Real path of the directory holding manifest.json and the files. */
  dir: string;
  /** Hash of the manifest's file list and integrity values. */
  buildId: string;
  /** Every file the manifest lists, verified against its integrity value. Nothing else is served. */
  files: Map<string, RemoteFile>;
}

const sriFor = (body: Buffer) => `sha512-${createHash('sha512').update(body).digest('base64')}`;

/**
 * Reads, validates and verifies the remote in each configured directory. A remote is skipped
 * (and logged) when its manifest is invalid, a listed file is missing, outside the directory
 * (symlink), not a regular file, or does not match its integrity value, or when its id or app id
 * is already used. One bad remote never stops Kibana.
 *
 * The verified bytes are kept in memory and served from there, so what is served is exactly what
 * was verified, whatever happens to the directory later.
 */
export function loadRemoteApps(paths: string[], logger: Logger): LoadedRemoteApp[] {
  const apps: LoadedRemoteApp[] = [];

  for (const path of paths) {
    const skip = (reason: string) => logger.error(`Skipping remote app in [${path}]: ${reason}`);
    try {
      const app = loadRemoteApp(path);
      const duplicate = apps.find(
        (other) =>
          other.manifest.id === app.manifest.id ||
          other.manifest.contributes.app.id === app.manifest.contributes.app.id
      );
      if (duplicate) {
        skip(
          `id [${app.manifest.id}] or app id [${app.manifest.contributes.app.id}] is already used by [${duplicate.dir}]`
        );
        continue;
      }
      logger.info(
        `Found remote app [${app.manifest.id}@${app.manifest.version}] in [${app.dir}] (${app.files.size} files, build ${app.buildId})`
      );
      apps.push(app);
    } catch (error) {
      skip(error.message);
    }
  }

  return apps;
}

function loadRemoteApp(path: string): LoadedRemoteApp {
  let dir: string;
  let json: unknown;
  try {
    dir = realpathSync(path);
    json = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  } catch (error) {
    throw new Error(`cannot read manifest.json: ${error.message}`);
  }

  const problems = validateManifest(json);
  if (problems.length > 0) {
    throw new Error(`invalid manifest.json: ${problems.join('; ')}`);
  }
  const manifest = json as RemoteAppManifest;

  const files = new Map<string, RemoteFile>();
  let totalBytes = 0;
  for (const [name, integrity] of Object.entries(manifest.bundle.files)) {
    // the schema already allows plain file names only; check the real path anyway, so a symlink
    // cannot point outside the directory
    const filePath = join(dir, name);
    let realPath: string;
    try {
      realPath = realpathSync(filePath);
    } catch (error) {
      throw new Error(`file [${name}] does not exist`);
    }
    if (realPath !== filePath || !realPath.startsWith(dir + sep) || !statSync(realPath).isFile()) {
      throw new Error(`file [${name}] must be a regular file inside the remote's directory`);
    }
    const contentType = CONTENT_TYPES[extname(name)];
    if (!contentType) {
      throw new Error(`file [${name}] has a type that is not served`);
    }
    const body = readFileSync(realPath);
    totalBytes += body.length;
    if (totalBytes > MAX_REMOTE_BYTES) {
      throw new Error(`files are larger than ${MAX_REMOTE_BYTES} bytes`);
    }
    const actual = sriFor(body);
    if (actual !== integrity) {
      throw new Error(`file [${name}] does not match its integrity value (got ${actual})`);
    }
    files.set(name, { body, contentType });
  }

  const buildId = createHash('sha256')
    .update(
      Object.entries(manifest.bundle.files)
        .map(([name, integrity]) => `${name}\n${integrity}\n`)
        .sort()
        .join('')
    )
    .digest('hex')
    .slice(0, 16);

  return { manifest, dir, buildId, files };
}
