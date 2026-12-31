/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import {
  checkRollingUpgradeRules,
  durationToMs,
  isInNamespace,
  namespacePrefixes,
  negotiate,
  validateManifest,
  type HostDescriptor,
  type NegotiationResult,
  type PluginManifest,
} from '@kbn/platform-sdk';

/** Where a manifest comes from. Plugins without a shell are held to the naming rule. */
export interface AdmissionSource {
  /** `true` for `platformSdkHost.remotes` (no Kibana plugin shell, operator config). */
  remote: boolean;
  /** For messages: `registerPlugin` or the manifest path. */
  label: string;
}

export interface AdmissionResult {
  /** Why the plugin is refused. Empty when it may be registered. */
  problems: string[];
  /** Accepted, but worth an operator's attention (logged at warn). */
  warnings: string[];
  /** The manifest is structurally valid, so its routes can be registered to answer 503. */
  routesRegistrable: boolean;
  /**
   * The outcome of negotiation, which runs before validation: a manifest for a protocol or a
   * module version this host does not serve is `incompatible` (its new fields would only produce
   * schema errors), and `problems` stays empty.
   */
  negotiation: NegotiationResult;
}

interface Claim {
  pluginId: string;
}

type NameKind = 'savedObjectType' | 'taskType' | 'telemetryEventType' | 'featureFlag';

/**
 * Checks a manifest before the host registers anything from it, so a bad manifest disables that
 * plugin instead of stopping Kibana (core, Task Manager and the analytics client throw on
 * duplicates, and Elasticsearch refuses some mappings only at migration time):
 * - `validateManifest` (schema and rules R1-R9, which include mapping limits and EBT schemas);
 * - the plugin id and every registry name (saved object type, task type, EBT event type, feature
 *   flag) are not taken by another SDK plugin (flags are read-only, but a flag belongs to 1 plugin);
 * - names follow the naming rule (`namespacePrefixes`): refused for remotes, logged for plugins
 *   with a Kibana shell, whose names may predate the SDK;
 * - remote routes stay under `/api/<id>` and `/internal/<id>`.
 * Names registered by Kibana plugins that set up before this host make core throw at registration,
 * which `registerContributions` catches. Names registered by Kibana plugins that set up after it
 * cannot be seen from here (core lists no types at setup); the naming rule keeps remotes out of
 * Kibana's names as long as a remote's id is not a Kibana plugin's id.
 */
export class Admission {
  private readonly ids = new Map<string, Claim>();
  private readonly names = {
    savedObjectType: new Map<string, Claim>(),
    taskType: new Map<string, Claim>(),
    telemetryEventType: new Map<string, Claim>(),
    featureFlag: new Map<string, Claim>(),
  };

  constructor(private readonly options: { maxScopeLifetimeMs: number }) {}

  /**
   * Decides whether a manifest may be registered. Order matters:
   * 1. negotiation (protocol, then each need). A newer manifest is refused as `incompatible` with
   *    the versions, before its unknown fields can produce schema errors;
   * 2. validation (schema, R1 to R9) and, unless the manifest is structurally broken, every other
   *    check at once (id, collisions, naming, route ownership, R10), so an operator sees all the
   *    problems after 1 restart.
   */
  check(manifest: unknown, source: AdmissionSource, host: HostDescriptor): AdmissionResult {
    const negotiation = negotiate(manifest as PluginManifest, host);
    const schemaProblems = validateManifest(manifest);
    const structural = schemaProblems.some((problem) => !/^R\d+: /.test(problem));
    const candidate = manifest as Partial<PluginManifest> | undefined;
    const negotiable =
      Number.isInteger(candidate?.protocol) &&
      typeof candidate?.needs === 'object' &&
      candidate.needs !== null &&
      !Array.isArray(candidate.needs);
    if (negotiable && !negotiation.ok) {
      return { problems: [], warnings: [], routesRegistrable: !structural, negotiation };
    }
    if (structural) {
      // Structural problems make the declarations untrustworthy: register nothing of them.
      return { problems: schemaProblems, warnings: [], routesRegistrable: false, negotiation };
    }
    const m = manifest as PluginManifest;
    const problems: string[] = [...schemaProblems];
    const warnings: string[] = [];

    const owner = this.ids.get(m.id);
    if (owner) {
      problems.push(`plugin id "${m.id}" is already registered`);
      return { problems, warnings, routesRegistrable: false, negotiation };
    }

    const rollingUpgrade = checkRollingUpgradeRules(m);
    if (rollingUpgrade.length > 0) {
      if (source.remote) problems.push(...rollingUpgrade);
      else {
        warnings.push(
          ...rollingUpgrade.map(
            (problem) => `${problem}; allowed because the plugin has a Kibana shell`
          )
        );
      }
    }

    const { contributes } = m;
    const named: Array<readonly [NameKind, string, string]> = [
      ...(contributes.savedObjectTypes ?? []).map(
        (type) => ['savedObjectType', type.name, 'saved object type'] as const
      ),
      ...(contributes.tasks ?? []).map((task) => ['taskType', task.type, 'task type'] as const),
      ...(contributes.telemetryEvents ?? []).map(
        (event) => ['telemetryEventType', event.eventType, 'telemetry event type'] as const
      ),
      ...(contributes.featureFlags ?? []).map(
        (flag) => ['featureFlag', flag.key, 'feature flag'] as const
      ),
    ];
    for (const [kind, name, label] of named) {
      const claim = this.names[kind].get(name);
      if (claim) {
        problems.push(`${label} "${name}" is already registered by SDK plugin "${claim.pluginId}"`);
      }
    }

    const outOfNamespace = [
      ...(contributes.savedObjectTypes ?? []).map((t) => `saved object type "${t.name}"`),
      ...(contributes.telemetryEvents ?? []).map((e) => `telemetry event type "${e.eventType}"`),
      ...(contributes.featureFlags ?? []).map((f) => `feature flag "${f.key}"`),
    ].filter((label) => !isInNamespace(m.id, /"(.*)"$/.exec(label)![1]));
    if (outOfNamespace.length > 0) {
      const message = `names outside the plugin's namespace (${namespacePrefixes(m.id).join(
        ', '
      )} followed by ":", "-", "_" or "."): ${outOfNamespace.join(', ')}`;
      if (source.remote) problems.push(message);
      else warnings.push(`${message}; allowed because the plugin has a Kibana shell`);
    }

    if (source.remote) {
      const outside = (contributes.routes ?? []).filter((route) => !isOwnedPath(m.id, route.path));
      if (outside.length > 0) {
        problems.push(
          `a plugin without a Kibana plugin shell may only declare routes under /api/${m.id}/ or ` +
            `/internal/${m.id}/ (got ${outside.map((route) => route.path).join(', ')})`
        );
      }
    }

    for (const task of contributes.tasks ?? []) {
      if (task.timeout && durationToMs(task.timeout) > this.options.maxScopeLifetimeMs) {
        warnings.push(
          `task type "${task.type}" declares timeout ${task.timeout}; runs are cut at ` +
            `platformSdkHost.maxScopeLifetime (${this.options.maxScopeLifetimeMs} ms)`
        );
      }
    }
    return { problems, warnings, routesRegistrable: true, negotiation };
  }

  /** Records the plugin's id and names once it is registered. */
  claim(manifest: PluginManifest) {
    const claim = { pluginId: manifest.id };
    this.ids.set(manifest.id, claim);
    for (const type of manifest.contributes.savedObjectTypes ?? []) {
      this.names.savedObjectType.set(type.name, claim);
    }
    for (const task of manifest.contributes.tasks ?? []) {
      this.names.taskType.set(task.type, claim);
    }
    for (const event of manifest.contributes.telemetryEvents ?? []) {
      this.names.telemetryEventType.set(event.eventType, claim);
    }
    for (const flag of manifest.contributes.featureFlags ?? []) {
      this.names.featureFlag.set(flag.key, claim);
    }
  }

  /** Whether `id` was admitted (a refused plugin's id stays free). */
  has(id: string) {
    return this.ids.has(id);
  }
}

/** Whether `path` is under `/api/<id>` or `/internal/<id>`. */
export function isOwnedPath(id: unknown, path: unknown) {
  if (typeof id !== 'string' || typeof path !== 'string') return false;
  return [`/api/${id}`, `/internal/${id}`].some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`)
  );
}
