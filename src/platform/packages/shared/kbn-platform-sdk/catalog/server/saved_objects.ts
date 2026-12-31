/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * savedObjects.types@1 and savedObjects.client@1. Implemented on the PoC branch
 * (`kibana-split-poc` 632c41f97152, `src/modules/saved_objects.ts`). The types below restate that
 * module, because this catalog's base commit predates it. Where this file and the implementation
 * differ, the implementation wins. Operations marked `status: 'specified'` are proposals on top of
 * it (see "Divergences" in SURFACE.md).
 *
 * Types are data. Only declarative model versions can be expressed: changes that need a function
 * (`data_backfill` with its `backfillFn`, `unsafe_transform`, legacy `migrations`,
 * `management.getTitle` and similar) are code and fail manifest validation.
 *
 * Every client call says who it acts as. `as: currentUser` needs a request scope and uses Kibana's
 * scoped client (privileges, spaces extension, audit log). `as: internalUser` needs the
 * `savedObjects.internalUser` permission and uses an internal repository limited to the plugin's
 * own declared types. Saved objects outcomes (not found, conflict, refused by the security
 * extension) are data, `{ error }` with status 200; SDK transport and authorization problems are
 * error envelopes.
 */

import type { JsonObject, JsonValue, None } from '../types';
import { defineModule } from '../types';

// ---------------------------------------------------------------------------
// savedObjects.types@1 (implemented)
// ---------------------------------------------------------------------------

export type SavedObjectNamespaceType = 'single' | 'multiple' | 'multiple-isolated' | 'agnostic';

/**
 * Attribute schema of a model version, a small subset of JSON Schema. The host turns it into the
 * model version's `create` schema (unknown attributes rejected) and its `forwardCompatibility`
 * schema (unknown attributes dropped).
 */
export type SavedObjectAttributeSchema =
  | { type: 'string'; minLength?: number; maxLength?: number; enum?: string[] }
  | { type: 'boolean' }
  | { type: 'integer' | 'number'; minimum?: number; maximum?: number }
  | { type: 'array'; items: SavedObjectAttributeSchema; minItems?: number; maxItems?: number }
  | {
      type: 'object';
      properties: { [key: string]: SavedObjectAttributeSchema };
      required?: string[];
    };

/** A declarative model version change. `data_backfill` and `unsafe_transform` are code. */
export type SavedObjectModelVersionChange =
  | { type: 'mappings_addition'; addedMappings: JsonObject }
  | { type: 'mappings_deprecation'; deprecatedMappings: string[] }
  | { type: 'data_removal'; removedAttributePaths: string[] };

export interface SavedObjectModelVersionDeclaration {
  changes: SavedObjectModelVersionChange[];
  schemas?: { attributes?: SavedObjectAttributeSchema & { type: 'object' } };
}

/** Entry of `manifest.contributes.savedObjectTypes`. */
export interface SavedObjectTypeDeclaration {
  name: string;
  namespaceType: SavedObjectNamespaceType;
  hidden?: boolean;
  mappings: { dynamic?: false | 'strict'; properties: JsonObject };
  management?: {
    importableAndExportable?: boolean;
    /**
     * Proposed (not implemented): the attribute that holds the title, replacing `getTitle`, and an
     * in-app URL as a path template, replacing `getInAppUrl` (sloShared, for example).
     */
    titleAttribute?: string;
    inAppUrl?: { pathTemplate: string; uiCapabilitiesPath: string };
  };
  /** Keys are consecutive integers from `"1"`. */
  modelVersions?: { [version: string]: SavedObjectModelVersionDeclaration };
}

export interface SavedObjectsTypesContributions {
  /** Owned by `savedObjects.types`. Core registry. */
  savedObjectTypes: SavedObjectTypeDeclaration[];
}

export interface SavedObjectsTypesHostCalls {
  /**
   * Proposed (not implemented): registered types as data (name, hidden, namespace type, index).
   *
   * Replaces `core.start.savedObjects.getTypeRegistry` (12 plugins),
   * `type.ISavedObjectTypeRegistry.getType` (6 plugins) and
   * `type.ISavedObjectTypeRegistry.getAllTypes` (4 plugins).
   */
  getTypes(params: { names?: string[] }): Promise<{
    types: Array<{ name: string; hidden: boolean; namespaceType: string; index: string }>;
  }>;
}

export const SAVED_OBJECTS_TYPES_MODULE = defineModule<
  SavedObjectsTypesHostCalls,
  None,
  SavedObjectsTypesContributions
>({
  name: 'savedObjects.types',
  side: 'server',
  version: '1.0',
  status: 'implemented',
  kinds: ['manifest', 'host_calls'],
  owner: '@elastic/kibana-core',
  description:
    'Saved object types as data (mappings, declarative model versions), registered by the host at setup.',
  contributions: {
    savedObjectTypes: {
      summary: 'Saved object type declarations.',
      replaces: [{ api: 'core.setup.savedObjects.registerType', plugins: 70 }],
      since: '1.0',
    },
  },
  hostCalls: {
    getTypes: {
      summary: 'Registered types as data.',
      replaces: [
        { api: 'core.start.savedObjects.getTypeRegistry', plugins: 12 },
        { api: 'type.ISavedObjectTypeRegistry.getType', plugins: 6 },
        { api: 'type.ISavedObjectTypeRegistry.getAllTypes', plugins: 4 },
      ],
      since: '1.1',
      scope: 'any',
      status: 'specified',
    },
  },
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    {
      api: 'core.start.savedObjects.getIndexForType',
      plugins: 13,
      how: 'getTypes (1.1) returns the index.',
      status: 'specified',
    },
    {
      api: 'core.setup.savedObjects.getDefaultIndex',
      plugins: 6,
      how: 'getTypes (1.1) returns the index.',
      status: 'specified',
    },
  ],
  omitted: [],
  notes: [
    'Migration functions (legacy migrations map, data_backfill backfillFn, unsafe_transform) are code. A type that needs them keeps a Kibana plugin shell until backfills are a callback.',
  ],
});

// ---------------------------------------------------------------------------
// savedObjects.client@1 (implemented)
// ---------------------------------------------------------------------------

export type SavedObjectsActor = 'currentUser' | 'internalUser';

export interface SavedObjectReference {
  type: string;
  id: string;
  name: string;
}

/** A saved objects outcome that is not a success. */
export interface SavedObjectsError {
  code:
    | 'notFound'
    | 'conflict'
    | 'forbidden'
    | 'badRequest'
    | 'unsupportedType'
    | 'tooManyRequests'
    | 'entityTooLarge'
    | 'unavailable'
    | 'general';
  statusCode: number;
  error: string;
  message: string;
  /**
   * Proposed (not implemented): `true` when the object exists but its encrypted attributes could
   * not be decrypted, so plugins can replace `isEncryptionError` for per-object errors too.
   */
  encryptionError?: boolean;
}

/** A saved object as plain data. Dates are ISO strings. */
export interface SavedObjectData {
  id: string;
  type: string;
  attributes: JsonObject;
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

/** Every client response: exactly 1 of `result` and `error`. */
export type SavedObjectsOutcome<T> =
  | { result: T; error?: undefined }
  | { result?: undefined; error: SavedObjectsError };

interface ActorBody {
  as: SavedObjectsActor;
}

type Refresh = boolean | 'wait_for';

export interface SavedObjectsFindRequest extends ActorBody {
  type: string | string[];
  page?: number;
  perPage?: number;
  sortField?: string;
  sortOrder?: 'asc' | 'desc';
  fields?: string[];
  search?: string;
  searchFields?: string[];
  defaultSearchOperator?: 'AND' | 'OR';
  /** KQL filter as a string. Kuery node trees are not part of the contract. */
  filter?: string;
  hasReference?: { type: string; id: string } | Array<{ type: string; id: string }>;
  namespaces?: string[];
  pit?: { id: string; keepAlive?: string };
  searchAfter?: Array<string | number | boolean | null>;
}

export interface SavedObjectsFindResult {
  saved_objects: Array<SavedObjectData & { score: number; sort?: JsonValue[] }>;
  total: number;
  page: number;
  per_page: number;
  pit_id?: string;
}

export interface SavedObjectsClientHostCalls {
  /**
   * Replaces `type.SavedObjectsClientContract.get` (55 plugins) and
   * `type.ISavedObjectsRepository.get` (11 plugins).
   */
  get(
    params: ActorBody & { type: string; id: string; namespace?: string }
  ): Promise<SavedObjectsOutcome<SavedObjectData>>;
  /** Replaces `type.SavedObjectsClientContract.bulkGet` (28 plugins). */
  bulkGet(
    params: ActorBody & {
      objects: Array<{ type: string; id: string; namespaces?: string[]; fields?: string[] }>;
      namespace?: string;
    }
  ): Promise<SavedObjectsOutcome<{ saved_objects: SavedObjectData[] }>>;
  /**
   * Replaces `type.SavedObjectsClientContract.create` (53 plugins) and
   * `type.ISavedObjectsRepository.create` (6 plugins).
   */
  create(
    params: ActorBody & {
      type: string;
      attributes: JsonObject;
      id?: string;
      overwrite?: boolean;
      version?: string;
      references?: SavedObjectReference[];
      namespace?: string;
      initialNamespaces?: string[];
      refresh?: Refresh;
    }
  ): Promise<SavedObjectsOutcome<SavedObjectData>>;
  /** Replaces `type.SavedObjectsClientContract.bulkCreate` (11 plugins). */
  bulkCreate(
    params: ActorBody & {
      objects: Array<{
        type: string;
        attributes: JsonObject;
        id?: string;
        version?: string;
        references?: SavedObjectReference[];
        initialNamespaces?: string[];
      }>;
      overwrite?: boolean;
      namespace?: string;
      refresh?: Refresh;
    }
  ): Promise<SavedObjectsOutcome<{ saved_objects: SavedObjectData[] }>>;
  /**
   * `mergeAttributes: false` replaces the attributes; `upsert` creates the object when missing.
   *
   * Replaces `type.SavedObjectsClientContract.update` (40 plugins) and
   * `type.ISavedObjectsRepository.update` (6 plugins).
   */
  update(
    params: ActorBody & {
      type: string;
      id: string;
      attributes: JsonObject;
      version?: string;
      references?: SavedObjectReference[];
      mergeAttributes?: boolean;
      upsert?: JsonObject;
      namespace?: string;
      refresh?: Refresh;
    }
  ): Promise<SavedObjectsOutcome<SavedObjectData>>;
  /** Replaces `type.SavedObjectsClientContract.bulkUpdate` (9 plugins). */
  bulkUpdate(
    params: ActorBody & {
      objects: Array<{
        type: string;
        id: string;
        attributes: JsonObject;
        version?: string;
        references?: SavedObjectReference[];
        namespace?: string;
        mergeAttributes?: boolean;
      }>;
      namespace?: string;
      refresh?: Refresh;
    }
  ): Promise<SavedObjectsOutcome<{ saved_objects: SavedObjectData[] }>>;
  /**
   * Replaces `type.SavedObjectsClientContract.delete` (42 plugins) and
   * `type.ISavedObjectsRepository.delete` (7 plugins).
   */
  delete(
    params: ActorBody & {
      type: string;
      id: string;
      force?: boolean;
      namespace?: string;
      refresh?: Refresh;
    }
  ): Promise<SavedObjectsOutcome<JsonObject>>;
  /** Replaces `type.SavedObjectsClientContract.bulkDelete` (14 plugins). */
  bulkDelete(
    params: ActorBody & {
      objects: Array<{ type: string; id: string }>;
      force?: boolean;
      namespace?: string;
      refresh?: Refresh;
    }
  ): Promise<
    SavedObjectsOutcome<{
      statuses: Array<{ type: string; id: string; success: boolean; error?: SavedObjectsError }>;
    }>
  >;
  /**
   * Find, with point in time paging through `pit` and `searchAfter`.
   *
   * Replaces `type.SavedObjectsClientContract.find` (53 plugins),
   * `type.ISavedObjectsRepository.find` (15 plugins), and with openPointInTime and
   * closePointInTime the finder objects `type.SavedObjectsClientContract.createPointInTimeFinder`
   * (24 plugins) and `type.ISavedObjectsRepository.createPointInTimeFinder` (8 plugins).
   */
  find(params: SavedObjectsFindRequest): Promise<SavedObjectsOutcome<SavedObjectsFindResult>>;
  /** Replaces `type.SavedObjectsClientContract.openPointInTimeForType` (5 plugins). */
  openPointInTime(
    params: ActorBody & { type: string | string[]; keepAlive?: string; namespaces?: string[] }
  ): Promise<SavedObjectsOutcome<{ id: string }>>;
  /** Closes a point in time opened with openPointInTime. */
  closePointInTime(
    params: ActorBody & { id: string }
  ): Promise<SavedObjectsOutcome<{ succeeded: boolean }>>;
  /**
   * Proposed (not implemented): resolve 1 object with alias handling.
   *
   * Replaces `type.SavedObjectsClientContract.resolve` (17 plugins).
   */
  resolve(params: ActorBody & { type: string; id: string; namespace?: string }): Promise<
    SavedObjectsOutcome<{
      saved_object: SavedObjectData;
      outcome: 'exactMatch' | 'aliasMatch' | 'conflict';
      alias_target_id?: string;
    }>
  >;
}

const so = (summary: string, replaces: Array<{ api: string; plugins: number }>) => ({
  summary,
  replaces,
  since: '1.0' as const,
  scope: 'any' as const,
  permission: 'savedObjects.internalUser',
});

export const SAVED_OBJECTS_CLIENT_MODULE = defineModule<SavedObjectsClientHostCalls, None, None>({
  name: 'savedObjects.client',
  side: 'server',
  version: '1.0',
  status: 'implemented',
  kinds: ['host_calls'],
  owner: '@elastic/kibana-core',
  description:
    "Saved objects CRUD, find, bulk and point in time as the current user, or as an internal repository limited to the plugin's own types.",
  contributions: {},
  hostCalls: {
    get: so('Get 1 object.', [
      { api: 'type.SavedObjectsClientContract.get', plugins: 55 },
      { api: 'type.ISavedObjectsRepository.get', plugins: 11 },
    ]),
    bulkGet: so('Get several objects.', [
      { api: 'type.SavedObjectsClientContract.bulkGet', plugins: 28 },
    ]),
    create: so('Create 1 object.', [
      { api: 'type.SavedObjectsClientContract.create', plugins: 53 },
      { api: 'type.ISavedObjectsRepository.create', plugins: 6 },
    ]),
    bulkCreate: so('Create several objects.', [
      { api: 'type.SavedObjectsClientContract.bulkCreate', plugins: 11 },
    ]),
    update: so('Update 1 object.', [
      { api: 'type.SavedObjectsClientContract.update', plugins: 40 },
      { api: 'type.ISavedObjectsRepository.update', plugins: 6 },
    ]),
    bulkUpdate: so('Update several objects.', [
      { api: 'type.SavedObjectsClientContract.bulkUpdate', plugins: 9 },
    ]),
    delete: so('Delete 1 object.', [
      { api: 'type.SavedObjectsClientContract.delete', plugins: 42 },
      { api: 'type.ISavedObjectsRepository.delete', plugins: 7 },
    ]),
    bulkDelete: so('Delete several objects.', [
      { api: 'type.SavedObjectsClientContract.bulkDelete', plugins: 14 },
    ]),
    find: so('Find objects, with point in time paging.', [
      { api: 'type.SavedObjectsClientContract.find', plugins: 53 },
      { api: 'type.ISavedObjectsRepository.find', plugins: 15 },
      { api: 'type.SavedObjectsClientContract.createPointInTimeFinder', plugins: 24 },
      { api: 'type.ISavedObjectsRepository.createPointInTimeFinder', plugins: 8 },
    ]),
    openPointInTime: so('Open a point in time.', [
      { api: 'type.SavedObjectsClientContract.openPointInTimeForType', plugins: 5 },
    ]),
    closePointInTime: so('Close a point in time.', []),
    resolve: {
      ...so('Resolve 1 object with alias handling.', [
        { api: 'type.SavedObjectsClientContract.resolve', plugins: 17 },
      ]),
      since: '1.1',
      status: 'specified',
    },
  },
  callbacks: {},
  permissions: [
    {
      name: 'savedObjects.internalUser',
      summary: "Use an internal repository limited to the plugin's own declared types.",
    },
  ],
  coveredWithoutOperation: [
    {
      api: 'core.start.savedObjects.getScopedClient',
      plugins: 52,
      how: '`as: currentUser` in a request scope.',
    },
    {
      api: 'core.start.savedObjects.createInternalRepository',
      plugins: 50,
      how: '`as: internalUser` with the savedObjects.internalUser permission, own types only.',
    },
    {
      api: 'core.requestContext.savedObjects.client',
      plugins: 49,
      how: '`as: currentUser` in a request scope.',
    },
    {
      api: 'core.requestContext.savedObjects.getClient',
      plugins: 17,
      how: "`as: currentUser`; hidden types are included when they are the plugin's own.",
    },
    {
      api: 'core.start.savedObjects.getUnsafeInternalClient',
      plugins: 16,
      how: '`as: internalUser`, own types only.',
    },
    {
      api: 'type.SavedObjectsClientContract.getCurrentNamespace',
      plugins: 13,
      how: 'scope.space.',
    },
    {
      api: 'type.SavedObjectsClientContract.asScopedToNamespace',
      plugins: 12,
      how: 'The namespace param.',
    },
  ],
  omitted: [
    {
      api: 'type.ISavedObjectsImporter.import',
      plugins: 8,
      reason: 'Import and export stream NDJSON files; they wait for a streaming transport.',
    },
    {
      api: 'type.SavedObjectsClientContract.updateObjectsSpaces',
      plugins: 6,
      reason: '1.1 candidate.',
    },
    {
      api: 'type.ISavedObjectsRepository.incrementCounter',
      plugins: 4,
      reason: '1.1 candidate; usage counters cover the common use.',
    },
  ],
  notes: [
    'find has no `hasNoReference` (links excludes tags with it) and no `aggs`; both are 1.1 candidates.',
    "An internal repository limited to the plugin's own types does not cover plugins that read other plugins' hidden types internally; those keep a Kibana shell.",
  ],
});
