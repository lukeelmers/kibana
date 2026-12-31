/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { PluginManifest } from './manifest';
import type { HostDescriptor } from './protocol';
import { formatModuleRef, parseModuleVersion, type ModuleVersion } from './versions';

export type NegotiationResult =
  | {
      ok: true;
      protocol: number;
      /** Module name to the version the host serves for it (same major, minor >= needed). */
      modules: Record<string, ModuleVersion>;
    }
  | {
      ok: false;
      /** Set when the plugin's protocol is not served by the host. */
      protocolMismatch?: { plugin: number; host: number[] };
      /** Modules the plugin needs that the host does not serve at all. */
      missingModules: string[];
      /** Modules the host serves, but not at a version that satisfies the plugin. */
      unsupportedVersions: Array<{
        module: string;
        needed: ModuleVersion;
        served: ModuleVersion[];
      }>;
      /** 1 line per problem, for logs and error envelopes. */
      reasons: string[];
    };

/**
 * Decides whether a plugin built against `manifest` can run on a host described by `host`.
 *
 * Rules (protocol 1):
 * - the manifest protocol must be in `host.protocol` (checked first: a host refuses a manifest for
 *   a protocol it does not serve without reading the rest);
 * - for every `needs` entry `"<major>.<minor>"`, the host must serve the same major with a minor
 *   greater than or equal to the needed minor. A host may serve several majors side by side, so a
 *   plugin built against an older major keeps working until the host drops that major.
 */
export function negotiate(manifest: PluginManifest, host: HostDescriptor): NegotiationResult {
  const reasons: string[] = [];
  const missingModules: string[] = [];
  const unsupportedVersions: Array<{
    module: string;
    needed: ModuleVersion;
    served: ModuleVersion[];
  }> = [];
  let protocolMismatch: { plugin: number; host: number[] } | undefined;

  if (!host.protocol.includes(manifest?.protocol)) {
    protocolMismatch = { plugin: manifest?.protocol, host: host.protocol };
    reasons.push(
      `plugin speaks protocol ${manifest?.protocol}, host serves ${host.protocol.join(', ')}`
    );
  }

  const modules: Record<string, ModuleVersion> = {};
  // Runs before the manifest schema (a newer manifest must get versions, not schema errors), so
  // `needs` may be anything here.
  const needs =
    typeof manifest?.needs === 'object' && manifest.needs !== null && !Array.isArray(manifest.needs)
      ? manifest.needs
      : {};
  for (const [name, needed] of Object.entries(needs)) {
    // `Object.hasOwn`: a need called `constructor` must not find `Object.prototype.constructor`.
    const served = Object.hasOwn(host.modules, name) ? host.modules[name] : [];
    const match = findSatisfying(needed, served);
    if (served.length === 0) {
      missingModules.push(name);
      reasons.push(`host does not serve module "${name}"`);
    } else if (!match) {
      unsupportedVersions.push({ module: name, needed, served });
      reasons.push(
        `plugin needs ${formatModuleRef(name, needed)}, host serves ${served
          .map((version) => formatModuleRef(name, version))
          .join(', ')}`
      );
    } else {
      modules[name] = match;
    }
  }

  if (reasons.length > 0) {
    return { ok: false, protocolMismatch, missingModules, unsupportedVersions, reasons };
  }
  return { ok: true, protocol: manifest?.protocol, modules };
}

/** The served version with the same major and a minor >= the needed minor, if any. */
function findSatisfying(needed: ModuleVersion, served: ModuleVersion[]) {
  const want = parseModuleVersion(needed);
  if (!want) return undefined;
  return served.find((version) => {
    const have = parseModuleVersion(version);
    return have !== undefined && have.major === want.major && have.minor >= want.minor;
  });
}
