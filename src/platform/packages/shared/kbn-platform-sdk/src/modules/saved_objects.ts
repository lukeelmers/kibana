/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * savedObjects.types@1 and savedObjects.client@1
 *
 * Types are data. A plugin declares its saved object types in `manifest.contributes.savedObjectTypes`
 * and the host registers them with Kibana at setup, before any plugin process runs, so migrations
 * run on a fresh Elasticsearch whatever the plugin's placement. Only declarative model versions can
 * be expressed: changes that need a function (`data_backfill`, `unsafe_transform`, legacy
 * `migrations`, `management.getTitle` and friends) are not part of the contract and fail
 * manifest validation.
 *
 * The client is a set of host calls. Every call says who it acts as:
 * - `as: currentUser` needs a request scope. The host uses Kibana's scoped client for the end user's
 *   request, so the user's privileges, the spaces extension and the audit log apply. Hidden types are
 *   included only when they are the plugin's own declared types.
 * - `as: internalUser` needs the `savedObjects.internalUser` permission and works in any scope.
 *   The host uses an internal repository limited to the plugin's own declared types: any other
 *   type is refused with `403 forbidden`.
 *
 * Saved objects outcomes are data, like Elasticsearch responses: a missing object, a version
 * conflict or a refusal by the security extension comes back with status 200 as
 * `{ "error": SavedObjectsError }`. Transport and authorization problems of the SDK itself
 * (missing permission, scope closed) are error envelopes.
 */

/** A saved object type name, e.g. `nightshift-source`. */
export type SavedObjectTypeName = string;

export type SavedObjectNamespaceType = 'single' | 'multiple' | 'multiple-isolated' | 'agnostic';

/**
 * Attribute schema of a model version, a small subset of JSON Schema. The host turns it into the
 * model version's `create` schema (unknown attributes rejected) and its `forwardCompatibility` schema
 * (the same rules, unknown attributes dropped), which is the usual pattern for saved object types.
 */
export type SavedObjectAttributeSchema =
  | { type: 'string'; minLength?: number; maxLength?: number; enum?: string[] }
  | { type: 'boolean' }
  | { type: 'integer' | 'number'; minimum?: number; maximum?: number }
  | {
      type: 'array';
      items: SavedObjectAttributeSchema;
      minItems?: number;
      maxItems?: number;
    }
  | {
      type: 'object';
      properties: Record<string, SavedObjectAttributeSchema>;
      required?: string[];
    };

/** A declarative model version change. Function-based changes are not expressible. */
export type SavedObjectModelVersionChange =
  | { type: 'mappings_addition'; addedMappings: Record<string, unknown> }
  | { type: 'mappings_deprecation'; deprecatedMappings: string[] }
  | { type: 'data_removal'; removedAttributePaths: string[] };

export interface SavedObjectModelVersionDeclaration {
  changes: SavedObjectModelVersionChange[];
  schemas?: {
    /** Attributes of objects at this version. See `SavedObjectAttributeSchema`. */
    attributes?: SavedObjectAttributeSchema & { type: 'object' };
  };
}

/** Entry of `manifest.contributes.savedObjectTypes`. Owned by `savedObjects.types`. */
export interface SavedObjectTypeDeclaration {
  name: SavedObjectTypeName;
  namespaceType: SavedObjectNamespaceType;
  /** Hidden types are left out of the generic clients and Saved Objects Management. */
  hidden?: boolean;
  /** Elasticsearch mappings of the attributes, as Kibana expects them (`dynamic` and `properties`). */
  mappings: { dynamic?: false | 'strict'; properties: Record<string, unknown> };
  management?: { importableAndExportable?: boolean };
  /** Keys are consecutive integers from `"1"`. */
  modelVersions?: Record<string, SavedObjectModelVersionDeclaration>;
}

/**
 * savedObjects.client 1.1, manifest `savedObjectTypeAccess`: saved object types of other owners the
 * plugin may use as the current user. `read` needs the `savedObjects.readTypes` permission, `write`
 * (which includes read) needs `savedObjects.writeTypes`. Without it, `currentUser` calls are confined
 * to the plugin's own types. `internalUser` is always confined to the plugin's own types.
 */
export interface SavedObjectTypeAccess {
  read?: string[];
  write?: string[];
}

/** Limits on declared mappings, checked by `validateManifest`. */
export const SAVED_OBJECT_MAPPING_LIMITS = {
  /** Fields per type, counting object fields and multi-fields (`fields`). */
  maxFields: 100,
  /** Nesting depth of `properties`. */
  maxDepth: 5,
} as const;

/** Field types a declared mapping may use. Ask Kibana core to extend the list. */
export const SAVED_OBJECT_FIELD_TYPES = [
  'keyword',
  'text',
  'match_only_text',
  'wildcard',
  'boolean',
  'date',
  'date_nanos',
  'long',
  'integer',
  'short',
  'byte',
  'double',
  'float',
  'half_float',
  'scaled_float',
  'unsigned_long',
  'ip',
  'version',
  'binary',
  'flattened',
  'object',
] as const;

/**
 * Mapping parameters a declared field may use. Not allowed, among others: `copy_to` (writes into
 * other types' fields), `dynamic: true` or `runtime`, `nested` and `join` fields, analyzers,
 * `fielddata`, vector and inference fields.
 */
export const SAVED_OBJECT_FIELD_PARAMETERS = [
  'type',
  'properties',
  'fields',
  'ignore_above',
  'index',
  'doc_values',
  'enabled',
  'dynamic',
  'format',
  'scaling_factor',
  'norms',
  'ignore_malformed',
  'meta',
] as const;

export type SavedObjectsActor = 'currentUser' | 'internalUser';

export interface SavedObjectReference {
  type: string;
  id: string;
  name: string;
}

/** A saved object as plain data. Dates are ISO strings. */
export interface SavedObjectData<T = unknown> {
  id: string;
  type: string;
  attributes: T;
  references: SavedObjectReference[];
  version?: string;
  namespaces?: string[];
  created_at?: string;
  updated_at?: string;
  created_by?: string;
  updated_by?: string;
  managed?: boolean;
  coreMigrationVersion?: string;
  typeMigrationVersion?: string;
  /** Present on objects of a bulk result that failed. */
  error?: SavedObjectsError;
}

/**
 * A saved objects outcome that is not a success. `code` is the stable, machine-readable part:
 * `notFound` (404), `conflict` (409), `forbidden` (403, refused by the security extension),
 * `badRequest` (400), `unsupportedType` (400, e.g. a hidden type that is not the plugin's own),
 * `tooManyRequests` (429), `entityTooLarge` (413), `unavailable` (503, Elasticsearch unavailable),
 * `general` (anything else, 500).
 */
export interface SavedObjectsError {
  code: SavedObjectsErrorCode;
  statusCode: number;
  /** HTTP reason phrase, e.g. `Not Found`. */
  error: string;
  /** The message Kibana's client would have thrown. */
  message: string;
}

export const SAVED_OBJECTS_ERROR_CODES = [
  'notFound',
  'conflict',
  'forbidden',
  'badRequest',
  'unsupportedType',
  'tooManyRequests',
  'entityTooLarge',
  'unavailable',
  'general',
] as const;

export type SavedObjectsErrorCode = (typeof SAVED_OBJECTS_ERROR_CODES)[number];

/** Response of every `savedObjects.client` operation: exactly 1 of `result` and `error`. */
export type SavedObjectsOutcome<T> =
  | { result: T; error?: never }
  | { result?: never; error: SavedObjectsError };

interface ActorBody {
  as: SavedObjectsActor;
}

export interface SavedObjectsGetRequest extends ActorBody {
  type: string;
  id: string;
  namespace?: string;
}

export interface SavedObjectsBulkGetRequest extends ActorBody {
  objects: Array<{ type: string; id: string; namespaces?: string[]; fields?: string[] }>;
  namespace?: string;
}

export interface SavedObjectsCreateRequest extends ActorBody {
  type: string;
  attributes: Record<string, unknown>;
  id?: string;
  overwrite?: boolean;
  version?: string;
  references?: SavedObjectReference[];
  namespace?: string;
  initialNamespaces?: string[];
  refresh?: boolean | 'wait_for';
}

export interface SavedObjectsBulkCreateRequest extends ActorBody {
  objects: Array<{
    type: string;
    attributes: Record<string, unknown>;
    id?: string;
    version?: string;
    references?: SavedObjectReference[];
    initialNamespaces?: string[];
  }>;
  overwrite?: boolean;
  namespace?: string;
  refresh?: boolean | 'wait_for';
}

export interface SavedObjectsUpdateRequest extends ActorBody {
  type: string;
  id: string;
  attributes: Record<string, unknown>;
  version?: string;
  references?: SavedObjectReference[];
  /** `false` replaces the attributes instead of merging them (Kibana's `mergeAttributes`). */
  mergeAttributes?: boolean;
  upsert?: Record<string, unknown>;
  namespace?: string;
  refresh?: boolean | 'wait_for';
}

export interface SavedObjectsBulkUpdateRequest extends ActorBody {
  objects: Array<{
    type: string;
    id: string;
    attributes: Record<string, unknown>;
    version?: string;
    references?: SavedObjectReference[];
    namespace?: string;
    mergeAttributes?: boolean;
  }>;
  namespace?: string;
  refresh?: boolean | 'wait_for';
}

export interface SavedObjectsDeleteRequest extends ActorBody {
  type: string;
  id: string;
  force?: boolean;
  namespace?: string;
  refresh?: boolean | 'wait_for';
}

export interface SavedObjectsBulkDeleteRequest extends ActorBody {
  objects: Array<{ type: string; id: string }>;
  force?: boolean;
  namespace?: string;
  refresh?: boolean | 'wait_for';
}

export interface SavedObjectsFindRequest extends ActorBody {
  type: string | string[];
  page?: number;
  perPage?: number;
  sortField?: string;
  sortOrder?: 'asc' | 'desc';
  /** Attributes to return. Others are left out of `attributes`. */
  fields?: string[];
  /** `simple_query_string` search. */
  search?: string;
  searchFields?: string[];
  defaultSearchOperator?: 'AND' | 'OR';
  /** KQL filter as a string. Kuery node trees are not part of the contract. */
  filter?: string;
  hasReference?: { type: string; id: string } | Array<{ type: string; id: string }>;
  /** `["*"]` for every space (needs `as: internalUser` or a user allowed in every space). */
  namespaces?: string[];
  pit?: { id: string; keepAlive?: string };
  searchAfter?: Array<string | number | boolean | null>;
}

export interface SavedObjectsFindResult<T = unknown> {
  saved_objects: Array<SavedObjectData<T> & { score: number; sort?: unknown[] }>;
  total: number;
  page: number;
  per_page: number;
  pit_id?: string;
}

export interface SavedObjectsOpenPointInTimeRequest extends ActorBody {
  type: string | string[];
  keepAlive?: string;
  namespaces?: string[];
}

export interface SavedObjectsClosePointInTimeRequest extends ActorBody {
  id: string;
}

/**
 * Raw document id that a KQL filter on `<type>.id` compares against: `<space>:<type>:<id>` for a
 * `single` namespace type outside the default space, otherwise `<type>:<id>`. Local helper.
 */
export function savedObjectRawId(
  namespaceType: SavedObjectNamespaceType,
  space: string | undefined,
  type: string,
  id: string
) {
  const namespaced = namespaceType === 'single' && space !== undefined && space !== 'default';
  return namespaced ? `${space}:${type}:${id}` : `${type}:${id}`;
}
