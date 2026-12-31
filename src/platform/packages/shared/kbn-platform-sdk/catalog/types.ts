/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * Shared vocabulary of the API surface catalog.
 *
 * The catalog specifies every capability module a plugin may use when its code runs outside
 * Kibana's process. Each module file (`server/*.ts`, `browser/*.ts`) has 4 parts:
 *
 * 1. Manifest registration types: plain data the plugin declares in `manifest.contributes`.
 * 2. A host call interface: what the plugin may ask of Kibana. Every method takes 1 JSON params
 *    object and returns a promise of 1 JSON result.
 * 3. A callback interface: what Kibana invokes in the plugin, keyed by an id from the manifest.
 *    Every method takes 1 JSON input (the wire body minus the scope envelope) and returns a promise
 *    of 1 JSON result.
 * 4. A `ModuleSpec` constant: name, version, status, permissions, and for every operation the
 *    Kibana APIs it replaces with the number of plugins that call them today (from the SDK surface
 *    audit at Kibana fe4af4760418).
 *
 * `serializability.ts` applies `JsonSerializable` to every host call and callback signature, so a
 * function, class instance, Date, Map or `unknown` in a signature fails type checking.
 */

/** Any JSON value. Use this instead of `unknown` for open payloads, so serializability is checked. */
export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

export interface JsonObject {
  [key: string]: JsonValue | undefined;
}

/** JSON Schema (draft 2020-12) as plain data. */
export type JsonSchemaObject = JsonObject;

/** Epoch milliseconds. Dates never cross the boundary as objects. */
export type EpochMillis = number;

/** ISO 8601 date-time string, for fields that existing Kibana APIs expose as strings. */
export type IsoDateString = string;

/**
 * A Kibana duration string, e.g. `5m`, `30s`, `1h`. Same grammar as Task Manager and alerting
 * intervals.
 */
export type DurationString = string;

/** A `major.minor` module version. Every module in this catalog starts at `1.0`. */
export type CatalogModuleVersion = `${number}.${number}`;

// ---------------------------------------------------------------------------
// Serializability at the type level
// ---------------------------------------------------------------------------

type Primitive = string | number | boolean | null;

/**
 * Maps a type to the same type when every value of it survives a JSON round trip unchanged in
 * meaning, and to `never` (somewhere inside it) otherwise. Functions, symbols, bigints, `unknown`,
 * and any object with a function-valued member (Date, Map, Set, Promise, Buffer, class instances
 * with methods, Observables) are rejected. Optional properties are allowed: `undefined` is how an
 * absent optional field is spelled in TypeScript.
 */
export type JsonSerializable<T> = unknown extends T
  ? never
  : T extends Primitive
    ? T
    : T extends undefined
      ? T
      : T extends (...args: never[]) => unknown
        ? never
        : T extends symbol | bigint
          ? never
          : T extends ReadonlyArray<infer U>
            ? ReadonlyArray<JsonSerializable<U>>
            : T extends object
              ? { [K in keyof T]: JsonSerializable<T[K]> }
              : never;

/**
 * Replaces `unknown` with `JsonValue`, recursively. The implemented modules on the PoC branch use
 * `unknown` for open payloads (Elasticsearch bodies, log metadata) and rely on the runtime check
 * (`assertJsonSerializable`). This lets the type-level check still reject functions and class
 * instances in their signatures.
 */
export type UnknownAsJson<T> = unknown extends T
  ? JsonValue
  : T extends Primitive | undefined
    ? T
    : T extends (...args: never[]) => unknown
      ? T
      : T extends ReadonlyArray<infer U>
        ? Array<UnknownAsJson<U>>
        : T extends object
          ? { [K in keyof T]: UnknownAsJson<T[K]> }
          : T;

/** Applies `UnknownAsJson` to the params and result of every member of an interface. */
export type InterfaceUnknownAsJson<T> = {
  [K in keyof T]: T[K] extends (params: infer P) => Promise<infer R>
    ? (params: UnknownAsJson<P>) => Promise<UnknownAsJson<R>>
    : T[K];
};

/** `true` when `T` is JSON serializable. */
export type IsJsonSerializable<T> = [T] extends [JsonSerializable<T>] ? true : false;

/**
 * `true` when every member of `T` is a function of 1 JSON params object returning a promise of
 * JSON (or of `void`). Use on host call and callback interfaces.
 */
export type IsSerializableInterface<T> = {
  [K in keyof T]-?: T[K] extends (params: infer P) => Promise<infer R>
    ? IsJsonSerializable<P> extends true
      ? [R] extends [void]
        ? true
        : IsJsonSerializable<R>
      : false
    : false;
}[keyof T] extends true
  ? true
  : false;

/** Lists the members of `T` that break the serializability rule, for readable errors. */
export type NonSerializableMembers<T> = {
  [K in keyof T]-?: T[K] extends (params: infer P) => Promise<infer R>
    ? IsJsonSerializable<P> extends true
      ? [R] extends [void]
        ? never
        : IsJsonSerializable<R> extends true
          ? never
          : K
      : K
    : K;
}[keyof T];

/** Compile-time assertion helper: `const ok: Assert<IsSerializableInterface<X>> = true`. */
export type Assert<T extends true> = T;

// ---------------------------------------------------------------------------
// Module specification
// ---------------------------------------------------------------------------

/**
 * - `implemented`: interface and host implementation exist on the PoC branch.
 * - `being_implemented`: another stream is implementing it; this catalog holds a brief proposal.
 * - `specified`: interface specified here, no implementation.
 * - `redesign`: replaces an API the audit classifies `needs_redesign`; the replacement changes the
 *   call shape and costs plugin authors a code change beyond a mechanical port.
 */
export type ModuleStatus = 'implemented' | 'being_implemented' | 'specified' | 'redesign';

/** How a module crosses the boundary. A module may have several kinds. */
export type ModuleKind = 'manifest' | 'host_calls' | 'callbacks' | 'events' | 'local_lib';

export type ModuleSide = 'server' | 'browser';

/**
 * The scope a host call must be made in, or the scope kind a callback receives.
 * `request`: a user request (or a fake request built from a stored API key, e.g. a rule run).
 * `background`: no user (lifecycle, events, tasks without an API key).
 * `any`: either.
 */
export type ScopeRequirement = 'any' | 'request' | 'background';

/**
 * A Kibana API the operation replaces, as named in the audit (`sdk_surface_apis.csv`), with the
 * number of plugins that call it today on that side. A trailing `*` names a family (every API
 * with that prefix); its count is the number of distinct plugins using any member.
 */
export interface ReplacedApi {
  api: string;
  plugins: number;
}

export interface OperationSpec {
  /** One line on what the operation does. */
  summary: string;
  /** Kibana APIs this operation replaces. Empty for operations with no direct predecessor. */
  replaces: ReplacedApi[];
  /** Module version that introduced the operation. */
  since: CatalogModuleVersion;
  /** Host calls: required scope. Callbacks: scope kind of the envelope. */
  scope: ScopeRequirement;
  /** Permission the manifest must declare to use this operation. */
  permission?: string;
  /**
   * The audit classifies at least 1 replaced API as `needs_redesign`, and this operation is the
   * redesign. The section of SURFACE.md with the before and after sketch.
   */
  redesign?: string;
}

export interface ContributionSpec {
  /** One line on what the declaration registers. */
  summary: string;
  replaces: ReplacedApi[];
  since: CatalogModuleVersion;
  /**
   * When the registry belongs to a plugin (not core), the Registry Extensions point id this
   * contribution kind maps to. A manifest that contributes the kind lists the id in
   * `extensions.contributes`.
   */
  extensionPoint?: string;
  redesign?: string;
}

export interface PermissionSpec {
  name: string;
  summary: string;
}

/** An API the audit counts in this module's area that the catalog deliberately leaves out. */
export interface OmittedApi {
  api: string;
  plugins: number;
  reason: string;
}

/** An empty interface table, for modules without host calls, callbacks or contributions. */
export type None = Record<never, never>;

/** Maps every key of `T` to `V`, requiring all of them. Ties a spec table to an interface. */
export type SpecTable<T, V> = { [K in keyof T]-?: V };

export interface ModuleSpec<HostCalls = None, Callbacks = None, Contributions = None> {
  /** Dotted module name, e.g. `uiSettings` or `browser.notifications`. */
  name: string;
  side: ModuleSide;
  version: CatalogModuleVersion;
  status: ModuleStatus;
  kinds: ModuleKind[];
  /** GitHub team that owns the Kibana API this module fronts. */
  owner: string;
  description: string;
  /** Contribution kinds (keys of `manifest.contributes`) this module owns. */
  contributions: SpecTable<Contributions, ContributionSpec>;
  hostCalls: SpecTable<HostCalls, OperationSpec>;
  callbacks: SpecTable<Callbacks, OperationSpec>;
  permissions: PermissionSpec[];
  /** Host event types (values of `manifest.events`) this module emits. */
  events?: string[];
  /**
   * APIs that the module replaces without a dedicated operation: local libraries, data carried in
   * the scope envelope, or values available in another module's result.
   */
  coveredWithoutOperation?: Array<ReplacedApi & { how: string; redesign?: string }>;
  omitted: OmittedApi[];
  notes?: string[];
}

/** Erased module spec, for registries and tooling. */
export type AnyModuleSpec = ModuleSpec<object, object, object>;

/** Identity helper that keeps the literal types of a spec while checking it. */
export function defineModule<H, C, M>(spec: ModuleSpec<H, C, M>): ModuleSpec<H, C, M> {
  return spec;
}
