/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import semverSatisfies from 'semver/functions/satisfies';
import { formatModuleRef, parseModuleVersion, type ModuleVersion } from './versions';

/** What a host advertises to remotes. Field names follow the server SDK's host descriptor. */
export interface HostDescriptor {
  /** Entry contract versions the host speaks. */
  protocol: number[];
  /** SDK module name to every version of it the host serves, e.g. `{ http: ['2.0', '1.3'] }`. */
  modules: Record<string, ModuleVersion[]>;
  /** Shared singleton package name to the exact version the page provides. */
  shared: Record<string, string>;
}

export interface UnsupportedModuleVersion {
  module: string;
  needed: ModuleVersion;
  served: ModuleVersion[];
}

export interface SharedMismatch {
  name: string;
  range: string;
  /** The version the page provides, when the host shares the package at all. */
  provided?: string;
}

/** Fields shared by both outcomes. */
interface NegotiationBase {
  /**
   * Module name to the version the host serves for it (same major, minor >= needed), for every
   * need that matched. On failure this is what an operator override (`allowIncompatible`) builds
   * the SDK from.
   */
  modules: Record<string, ModuleVersion>;
}

export type NegotiationResult =
  | (NegotiationBase & { ok: true; protocol: number })
  | (NegotiationBase & {
      ok: false;
      /** Set when the remote's protocol is not served by the host. */
      protocolMismatch?: { remote: unknown; host: number[] };
      /** Modules the remote needs that the host does not serve at all. */
      missingModules: string[];
      /** Modules the host serves, but not at a version that satisfies the remote. */
      unsupportedVersions: UnsupportedModuleVersion[];
      /** Shared packages the host does not provide, or provides outside the remote's range. */
      sharedMismatches: SharedMismatch[];
      /** 1 line per problem, for error pages and logs. */
      reasons: string[];
    });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const ownEntries = (value: unknown): Array<[string, unknown]> =>
  isRecord(value) ? Object.entries(value) : [];

const ownValue = (record: unknown, key: string): unknown =>
  isRecord(record) && Object.hasOwn(record, key) ? record[key] : undefined;

/**
 * Decides whether a remote (described by its manifest) can run on a host.
 *
 * Rules (protocol 1), the same as the server SDK's `negotiate` plus shared packages:
 * - the manifest protocol must be in `host.protocol`;
 * - for every `needs` entry `"<major>.<minor>"`, the host must serve the same major with a minor
 *   greater than or equal to the needed minor;
 * - for every `shared` entry, the host must provide the package at a version inside the range.
 *
 * Total: it never throws, whatever it is given. Lookups use own keys only, so a need called
 * `constructor` or a shared package called `toString` is reported as missing rather than finding
 * something on `Object.prototype`. A malformed manifest or descriptor is reported as a reason.
 */
export function negotiate(manifest: unknown, host: HostDescriptor): NegotiationResult {
  const reasons: string[] = [];
  const missingModules: string[] = [];
  const unsupportedVersions: UnsupportedModuleVersion[] = [];
  const sharedMismatches: SharedMismatch[] = [];
  const modules: Record<string, ModuleVersion> = {};
  let protocolMismatch: { remote: unknown; host: number[] } | undefined;

  try {
    const hostProtocols = Array.isArray(host?.protocol) ? host.protocol : [];
    const protocol = ownValue(manifest, 'protocol');
    if (typeof protocol !== 'number' || !hostProtocols.includes(protocol)) {
      protocolMismatch = { remote: protocol, host: hostProtocols };
      reasons.push(
        `remote speaks protocol ${String(protocol)}, this Kibana serves ${
          hostProtocols.join(', ') || 'none'
        }`
      );
    }

    const needs = ownValue(manifest, 'needs');
    if (!isRecord(needs)) {
      reasons.push('remote manifest has no "needs" object');
    }
    for (const [name, needed] of ownEntries(needs)) {
      const servedValue = ownValue(host?.modules, name);
      const served = Array.isArray(servedValue)
        ? servedValue.filter((version): version is string => typeof version === 'string')
        : [];
      const want = parseModuleVersion(needed);
      if (!want) {
        reasons.push(`remote needs an invalid version of "${name}": ${String(needed)}`);
        continue;
      }
      const neededVersion = needed as ModuleVersion;
      if (served.length === 0) {
        missingModules.push(name);
        reasons.push(`this Kibana does not serve SDK module "${name}"`);
        continue;
      }
      const match = served.find((version) => {
        const have = parseModuleVersion(version);
        return have !== undefined && have.major === want.major && have.minor >= want.minor;
      });
      if (match) {
        modules[name] = match;
        continue;
      }
      unsupportedVersions.push({ module: name, needed: neededVersion, served });
      const servedMajors = served.map((version) => parseModuleVersion(version)?.major ?? 0);
      // same major with a lower minor, or only older majors: the host is behind the remote.
      // only newer majors: the remote is behind. otherwise the host skips that major.
      const hint =
        servedMajors.includes(want.major) || want.major > Math.max(...servedMajors)
          ? 'this Kibana is too old for it'
          : want.major < Math.min(...servedMajors)
            ? 'this Kibana is too new for it'
            : `this Kibana does not serve major ${want.major}`;
      reasons.push(
        `remote needs ${formatModuleRef(name, neededVersion)}, this Kibana serves ${served
          .map((version) => formatModuleRef(name, version))
          .join(', ')} (${hint})`
      );
    }

    const shared = ownValue(manifest, 'shared');
    if (!isRecord(shared)) {
      reasons.push('remote manifest has no "shared" object');
    }
    for (const [name, range] of ownEntries(shared)) {
      const provided = ownValue(host?.shared, name);
      const rangeText = String(range);
      if (typeof provided !== 'string') {
        sharedMismatches.push({ name, range: rangeText });
        reasons.push(
          `remote needs shared package ${name} ${rangeText}; this Kibana does not share it`
        );
        continue;
      }
      let inRange = false;
      try {
        inRange =
          typeof range === 'string' &&
          semverSatisfies(provided, range, { includePrerelease: true });
      } catch {
        inRange = false;
      }
      if (!inRange) {
        sharedMismatches.push({ name, range: rangeText, provided });
        reasons.push(
          `remote needs shared package ${name} ${rangeText}; this Kibana provides ${provided}`
        );
      }
    }
  } catch (error) {
    reasons.push(
      `compatibility could not be checked: ${error instanceof Error ? error.message : error}`
    );
  }

  if (reasons.length > 0) {
    return {
      ok: false,
      modules,
      protocolMismatch,
      missingModules,
      unsupportedVersions,
      sharedMismatches,
      reasons,
    };
  }
  return { ok: true, protocol: ownValue(manifest, 'protocol') as number, modules };
}
