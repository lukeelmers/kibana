/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * A module version, written `"<major>.<minor>"`, e.g. `"1.0"`. Same rules as the server
 * platform SDK (`@kbn/platform-sdk`):
 * - a breaking change creates a new major; a host may serve several majors side by side
 * - adding a member or an optional field bumps the minor; a remote built against `1.2` runs on
 *   any host that serves `1.2` or a later `1.x`
 */
export type ModuleVersion = string;

/** Same pattern as `spec/manifest.schema.json` (`$defs.moduleVersion`). */
export const MODULE_VERSION_PATTERN = /^[1-9][0-9]*\.(0|[1-9][0-9]*)$/;

export interface ParsedModuleVersion {
  major: number;
  minor: number;
}

/** Returns `{ major, minor }`, or `undefined` when `version` is not a valid module version. */
export function parseModuleVersion(version: unknown): ParsedModuleVersion | undefined {
  if (typeof version !== 'string' || !MODULE_VERSION_PATTERN.test(version)) {
    return undefined;
  }
  const [major, minor] = version.split('.').map(Number);
  return { major, minor };
}

/** Formats a module reference the way docs and errors write it, e.g. `http@1.0`. */
export function formatModuleRef(name: string, version: ModuleVersion): string {
  return `${name}@${version}`;
}
