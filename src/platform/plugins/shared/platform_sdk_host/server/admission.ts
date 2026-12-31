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

/**
 * How much Kibana trusts a manifest, which decides how strictly it is admitted:
 * - `bundled`: shipped in this Kibana build with the plugin's Kibana shell, so it was reviewed in
 *   Kibana's repository. Older names, routes outside `/api/<id>`, permissions and R10 are allowed
 *   (logged as warnings).
 * - `release`: a separately shipped release of a plugin with a shell
 *   (`placement.<id>.manifestPath`). It is untrusted input: every rule is a refusal, except what
 *   the bundled manifest (`baseline`) already has, which was reviewed. Permissions must be within
 *   `allowPermissions` (`placement.<id>.allowPermissions`), or the baseline's when the operator set
 *   none.
 * - `remote`: no Kibana shell (`platformSdkHost.remotes`). Every rule is a refusal; permissions must
 *   be within the operator's `allowPermissions`.
 */
export type ManifestTrust =
  | { kind: 'bundled' }
  | { kind: 'release'; baseline?: PluginManifest; allowPermissions?: string[] }
  | { kind: 'remote'; allowPermissions: string[] };

export interface AdmissionSource {
  trust: ManifestTrust;
  /** For messages: `registerPlugin` or the manifest path. */
  label: string;
}

export interface AdmissionResult {
  /** `true` when the manifest may be registered: negotiation succeeded and `problems` is empty. */
  ok: boolean;
  /**
   * Why the manifest is refused, besides negotiation. Filled even when negotiation failed: the
   * manifest is checked as far as this host understands it, so a newer module version never hides
   * a problem (only a newer protocol skips the checks, since this host cannot read its manifest).
   */
  problems: string[];
  /** Accepted, but worth an operator's attention (logged at warn). */
  warnings: string[];
  /** The outcome of negotiation, which runs first. */
  negotiation: NegotiationResult;
}

interface Claim {
  pluginId: string;
}

type NameKind = 'savedObjectType' | 'taskType' | 'telemetryEventType' | 'featureFlag';

/**
 * Checks a manifest before the host registers anything from it, so a bad manifest disables that
 * plugin instead of stopping Kibana (core, Task Manager and the analytics client throw on
 * duplicates, hapi throws on conflicting routes at HTTP start, and Elasticsearch refuses some
 * mappings only at migration time). A refused manifest registers nothing: no saved object types,
 * tasks, EBT event types or routes (see `PlatformSdkHostPlugin.registerInternal`).
 * - negotiation (protocol, then each need);
 * - `validateManifest` (schema and rules R1-R9, which include mapping limits and EBT schemas);
 * - the plugin id and every registry name (saved object type, task type, EBT event type, feature
 *   flag) are not taken by another SDK plugin (flags are read-only, but a flag belongs to 1 plugin);
 * - names follow the naming rule (`namespacePrefixes`);
 * - routes stay under `/api/<id>` and `/internal/<id>` (or, for a release, where the bundled
 *   manifest had them);
 * - permissions are within what the operator allowed;
 * - saved object model versions follow the 2-step rule (R10).
 * How each rule applies depends on `ManifestTrust`. Names registered by Kibana plugins that set up
 * before this host make core throw at registration, which `registerContributions` catches. Names
 * registered by Kibana plugins that set up after it cannot be seen from here (core lists no types
 * at setup); the naming rule keeps untrusted manifests out of Kibana's names as long as a remote's
 * id is not a Kibana plugin's id. Route collisions are checked when routes are registered, at start
 * (`RouteTable`).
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
   * Decides whether a manifest may be registered. Order:
   * 1. negotiation. A manifest for a protocol this host does not speak gets only that answer: its
   *    shape is unknown here, so other checks would only produce noise;
   * 2. validation (schema, R1 to R9). Structural problems stop here: the declarations cannot be
   *    trusted enough to check further;
   * 3. every other check at once (id, collisions, naming, routes, permissions, R10), so an
   *    operator sees all the problems after 1 restart.
   * Steps 2 and 3 run even when a module version did not negotiate.
   */
  check(manifest: unknown, source: AdmissionSource, host: HostDescriptor): AdmissionResult {
    const negotiation = negotiate(manifest as PluginManifest, host);
    const refuse = (problems: string[], warnings: string[] = []): AdmissionResult => ({
      ok: false,
      problems,
      warnings,
      negotiation,
    });
    if (
      !negotiation.ok &&
      negotiation.protocolMismatch &&
      Number.isInteger((manifest as PluginManifest)?.protocol)
    ) {
      return refuse([]);
    }
    const schemaProblems = validateManifest(manifest);
    if (schemaProblems.some((problem) => !/^R\d+: /.test(problem))) {
      return refuse(schemaProblems);
    }
    const m = manifest as PluginManifest;
    const { trust } = source;
    const baseline = trust.kind === 'release' ? trust.baseline : undefined;
    const problems: string[] = [...schemaProblems];
    const warnings: string[] = [];
    /** A rule broken: a warning for a bundled manifest, or for what the baseline already has. */
    const broken = (message: string, grandfathered: boolean) => {
      if (trust.kind === 'bundled') {
        warnings.push(`${message}; allowed because the manifest ships with Kibana`);
      } else if (grandfathered) {
        warnings.push(`${message}; allowed because the manifest bundled with Kibana has it`);
      } else {
        problems.push(message);
      }
    };

    if (this.ids.has(m.id)) {
      problems.push(`plugin id "${m.id}" is already registered`);
      return { ok: false, problems, warnings, negotiation };
    }

    const reviewedR10 = new Set(baseline ? checkRollingUpgradeRules(baseline) : []);
    for (const problem of checkRollingUpgradeRules(m)) {
      broken(problem, reviewedR10.has(problem));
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

    const baselineNames = new Set(baseline ? namespacedNames(baseline) : []);
    const outOfNamespace = namespacedNames(m).filter(
      (label) => !isInNamespace(m.id, /"(.*)"$/.exec(label)![1])
    );
    const newNames = outOfNamespace.filter((label) => !baselineNames.has(label));
    const prefix = `names outside the plugin's namespace (${namespacePrefixes(m.id).join(
      ', '
    )} followed by ":", "-", "_" or ".")`;
    if (newNames.length > 0) broken(`${prefix}: ${newNames.join(', ')}`, false);
    const oldNames = outOfNamespace.filter((label) => baselineNames.has(label));
    if (oldNames.length > 0) broken(`${prefix}: ${oldNames.join(', ')}`, true);

    if (trust.kind !== 'bundled') {
      const reviewed = new Set((baseline?.contributes.routes ?? []).map(routeKey));
      const outside = (contributes.routes ?? []).filter(
        (route) => !isOwnedPath(m.id, route.path) && !reviewed.has(routeKey(route))
      );
      if (outside.length > 0) {
        problems.push(
          `routes may only be declared under /api/${m.id}/ or /internal/${m.id}/` +
            `${baseline ? ' or where the manifest bundled with Kibana declares them' : ''} ` +
            `(got ${outside.map(routeKey).join(', ')})`
        );
      }
      const allowed =
        trust.kind === 'remote'
          ? trust.allowPermissions
          : (trust.allowPermissions ?? baseline?.permissions ?? []);
      const notAllowed = (m.permissions ?? []).filter((p) => !allowed.includes(p));
      if (notAllowed.length > 0) {
        const setting =
          trust.kind === 'remote'
            ? 'platformSdkHost.remotes[].allowPermissions'
            : `platformSdkHost.placement.${m.id}.allowPermissions${
                trust.allowPermissions || !baseline
                  ? ''
                  : ', or else the permissions of the bundled manifest'
              }`;
        problems.push(
          `permissions the operator did not allow (${setting}): ${notAllowed.join(', ')}`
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
    return { ok: negotiation.ok && problems.length === 0, problems, warnings, negotiation };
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

/** Names that the naming rule covers, labeled for messages (`saved object type "x"`). */
function namespacedNames(manifest: PluginManifest) {
  const { contributes } = manifest;
  return [
    ...(contributes.savedObjectTypes ?? []).map((t) => `saved object type "${t.name}"`),
    ...(contributes.telemetryEvents ?? []).map((e) => `telemetry event type "${e.eventType}"`),
    ...(contributes.featureFlags ?? []).map((f) => `feature flag "${f.key}"`),
  ];
}

/** `GET /api/x` for messages and comparisons. */
export function routeKey(route: { method: string; path: string }) {
  return `${route.method.toUpperCase()} ${route.path}`;
}

/** Whether `path` is under `/api/<id>` or `/internal/<id>`. */
export function isOwnedPath(id: unknown, path: unknown) {
  if (typeof id !== 'string' || typeof path !== 'string') return false;
  return [`/api/${id}`, `/internal/${id}`].some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`)
  );
}
