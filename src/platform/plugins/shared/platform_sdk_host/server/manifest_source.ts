/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { createHash } from 'crypto';
import Fs from 'fs';
import { canonicalJson } from '@kbn/platform-sdk';

/**
 * Identity of a manifest: `sha256:<hex>` of its RFC 8785 (JCS) canonical JSON. 2
 * manifests with the same hash are the same manifest, whatever their key order or formatting. The
 * hash says nothing about the code that serves it.
 */
export function manifestHash(manifest: unknown): string {
  return `sha256:${createHash('sha256').update(canonicalJson(manifest), 'utf8').digest('hex')}`;
}

/** Largest manifest file Kibana reads. */
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;

/**
 * Reads a manifest file shipped with a plugin artifact. Synchronous: it runs during Kibana's
 * setup, where everything the manifest declares is registered. Throws with a message for the log.
 */
export function readManifestFile(path: string): unknown {
  const stat = Fs.statSync(path);
  if (stat.size > MAX_MANIFEST_BYTES) {
    throw new Error(
      `${path} is ${stat.size} bytes; a manifest may be at most ${MAX_MANIFEST_BYTES}`
    );
  }
  const text = Fs.readFileSync(path, 'utf8');
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${path} is not JSON: ${error.message}`);
  }
}
