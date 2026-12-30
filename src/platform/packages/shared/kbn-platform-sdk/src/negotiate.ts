/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { formatModuleRef } from './catalog';
import type { PluginManifest } from './manifest';
import type { HostDescriptor } from './protocol';

export type NegotiationResult =
  | {
      ok: true;
      protocol: number;
      /** Module name to the major both sides will use. */
      modules: Record<string, number>;
    }
  | {
      ok: false;
      /** Set when the plugin's protocol is not served by the host. */
      protocolMismatch?: { plugin: number; host: number[] };
      /** Modules the plugin needs that the host does not serve at all. */
      missingModules: string[];
      /** Modules the host serves, but not at the major the plugin needs. */
      unsupportedMajors: Array<{ module: string; needed: number; served: number[] }>;
      /** 1 line per problem, for logs and error envelopes. */
      reasons: string[];
    };

/**
 * Decides whether a plugin built against `manifest` can run on a host described by `host`.
 *
 * Rules (protocol 1):
 * - the manifest protocol must be in `host.protocol`;
 * - for every `needs` entry, the host must serve exactly that major. A host serves the current and
 *   previous majors side by side, so a plugin built against an older major keeps working until the
 *   host drops that major. There is no "compatible newer major": a major is a breaking change.
 * Additive changes inside a major (new optional fields, new operations) need no negotiation.
 */
export function negotiate(manifest: PluginManifest, host: HostDescriptor): NegotiationResult {
  const reasons: string[] = [];
  const missingModules: string[] = [];
  const unsupportedMajors: Array<{ module: string; needed: number; served: number[] }> = [];
  let protocolMismatch: { plugin: number; host: number[] } | undefined;

  if (!host.protocol.includes(manifest.protocol)) {
    protocolMismatch = { plugin: manifest.protocol, host: host.protocol };
    reasons.push(
      `plugin speaks protocol ${manifest.protocol}, host serves ${host.protocol.join(', ')}`
    );
  }

  const modules: Record<string, number> = {};
  for (const [name, needed] of Object.entries(manifest.needs)) {
    const served = host.modules[name];
    if (!served || served.length === 0) {
      missingModules.push(name);
      reasons.push(`host does not serve module "${name}"`);
    } else if (!served.includes(needed)) {
      unsupportedMajors.push({ module: name, needed, served });
      reasons.push(
        `plugin needs ${formatModuleRef(name, needed)}, host serves ${served
          .map((major) => formatModuleRef(name, major))
          .join(', ')}`
      );
    } else {
      modules[name] = needed;
    }
  }

  if (reasons.length > 0) {
    return { ok: false, protocolMismatch, missingModules, unsupportedMajors, reasons };
  }
  return { ok: true, protocol: manifest.protocol, modules };
}
