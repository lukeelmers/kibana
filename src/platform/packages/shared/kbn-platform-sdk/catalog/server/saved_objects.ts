/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * savedObjects.types@1 and savedObjects.client@1. Being implemented on the PoC branch by another
 * stream; this is a brief proposal for comparison. Where the 2 differ, the implementation wins.
 */

import type { IsoDateString, JsonObject, JsonSchemaObject, None } from '../types';
import { defineModule } from '../types';

// ---------------------------------------------------------------------------
// savedObjects.types@1
// ---------------------------------------------------------------------------

/**
 * One model version as data. Mapping additions and data backfills are declarative today
 * (`mappings_addition`, `data_backfill` changes); only backfill functions are code, and they
 * become a named transform the host runs by callback in a later minor.
 */
export interface ModelVersionDeclaration {
  changes: Array<
    | { type: 'mappings_addition'; addedMappings: JsonObject }
    | { type: 'mappings_deprecation'; deprecatedMappings: string[] }
    | { type: 'data_removal'; removedAttributePaths: string[] }
  >;
  /** JSON Schemas replacing `schemas.forwardCompatibility` and `schemas.create`. */
  schemas?: { forwardCompatibility?: JsonSchemaObject; create?: JsonSchemaObject };
}

export interface SavedObjectTypeDeclaration {
  name: string;
  hidden: boolean;
  namespaceType: 'single' | 'multiple' | 'multiple-isolated' | 'agnostic';
  mappings: JsonObject;
  modelVersions?: Record<string, ModelVersionDeclaration>;
  management?: {
    importableAndExportable?: boolean;
    icon?: string;
    defaultSearchField?: string;
    /** Replaces `getTitle`: the attribute that holds the title. */
    titleAttribute?: string;
  };
  indexPattern?: string;
}

export interface SavedObjectsTypesContributions {
  /** Owned by `savedObjects.types`. Core registry. */
  savedObjectTypes: SavedObjectTypeDeclaration[];
}

export interface SavedObjectsTypesHostCalls {
  /**
   * Registered types as data (name, hidden, namespace type, index).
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
  status: 'being_implemented',
  kinds: ['manifest', 'host_calls'],
  owner: '@elastic/kibana-core',
  description: 'Saved object types as data (mappings, model versions) and the type registry.',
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
      since: '1.0',
      scope: 'any',
    },
  },
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    {
      api: 'core.start.savedObjects.getIndexForType',
      plugins: 13,
      how: 'getTypes returns the index.',
    },
    {
      api: 'core.setup.savedObjects.getDefaultIndex',
      plugins: 6,
      how: 'getTypes returns the index.',
    },
  ],
  omitted: [],
  notes: [
    'Migration functions (legacy migrations map, model version backfill functions) are code. A type that needs them keeps a Kibana plugin shell until backfills are a callback.',
  ],
});

// ---------------------------------------------------------------------------
// savedObjects.client@1
// ---------------------------------------------------------------------------

export interface SavedObjectWire {
  type: string;
  id: string;
  attributes: JsonObject;
  references: Array<{ type: string; id: string; name: string }>;
  namespaces?: string[];
  version?: string;
  updated_at?: IsoDateString;
  created_at?: IsoDateString;
  error?: { statusCode: number; error: string; message: string };
}

/** Who the call runs as. `internal` needs `savedObjects.internal` and lists hidden types it may use. */
export type SavedObjectsPrincipal = 'currentUser' | 'internal';

interface SoBase {
  as?: SavedObjectsPrincipal;
  /** Space override, as `asScopedToNamespace` today. Defaults to the scope's space. */
  namespace?: string;
}

export interface SavedObjectsClientHostCalls {
  /**
   * Replaces `type.SavedObjectsClientContract.get` (55 plugins) and
   * `type.ISavedObjectsRepository.get` (11 plugins).
   */
  get(params: SoBase & { type: string; id: string }): Promise<{ object: SavedObjectWire }>;
  /** Replaces `type.SavedObjectsClientContract.bulkGet` (28 plugins). */
  bulkGet(
    params: SoBase & { objects: Array<{ type: string; id: string }> }
  ): Promise<{ objects: SavedObjectWire[] }>;
  /** Replaces `type.SavedObjectsClientContract.resolve` (17 plugins). */
  resolve(
    params: SoBase & { type: string; id: string }
  ): Promise<{ object: SavedObjectWire; outcome: 'exactMatch' | 'aliasMatch' | 'conflict' }>;
  /**
   * Replaces `type.SavedObjectsClientContract.find` (53 plugins) and
   * `type.ISavedObjectsRepository.find` (15 plugins).
   */
  find(
    params: SoBase & {
      type: string | string[];
      search?: string;
      searchFields?: string[];
      filter?: string;
      page?: number;
      perPage?: number;
      sortField?: string;
      sortOrder?: 'asc' | 'desc';
      fields?: string[];
      hasReference?: Array<{ type: string; id: string }>;
      aggs?: JsonObject;
    }
  ): Promise<{
    saved_objects: SavedObjectWire[];
    total: number;
    page: number;
    per_page: number;
    aggregations?: JsonObject;
  }>;
  /**
   * Point-in-time iteration as pages, replacing the finder object.
   *
   * Replaces `type.SavedObjectsClientContract.createPointInTimeFinder` (24 plugins) and
   * `type.ISavedObjectsRepository.createPointInTimeFinder` (8 plugins).
   */
  findPage(
    params: SoBase & { type: string | string[]; filter?: string; perPage?: number; cursor?: string }
  ): Promise<{ saved_objects: SavedObjectWire[]; total: number; cursor?: string }>;
  /**
   * Replaces `type.SavedObjectsClientContract.create` (53 plugins) and
   * `type.ISavedObjectsRepository.create` (6 plugins).
   */
  create(
    params: SoBase & {
      type: string;
      id?: string;
      attributes: JsonObject;
      references?: SavedObjectWire['references'];
      overwrite?: boolean;
      initialNamespaces?: string[];
    }
  ): Promise<{ object: SavedObjectWire }>;
  /** Replaces `type.SavedObjectsClientContract.bulkCreate` (11 plugins). */
  bulkCreate(
    params: SoBase & {
      objects: Array<{
        type: string;
        id?: string;
        attributes: JsonObject;
        references?: SavedObjectWire['references'];
      }>;
      overwrite?: boolean;
    }
  ): Promise<{ objects: SavedObjectWire[] }>;
  /**
   * Replaces `type.SavedObjectsClientContract.update` (40 plugins) and
   * `type.ISavedObjectsRepository.update` (6 plugins).
   */
  update(
    params: SoBase & {
      type: string;
      id: string;
      attributes: JsonObject;
      version?: string;
      references?: SavedObjectWire['references'];
    }
  ): Promise<{ object: SavedObjectWire }>;
  /** Replaces `type.SavedObjectsClientContract.bulkUpdate` (9 plugins). */
  bulkUpdate(
    params: SoBase & {
      objects: Array<{ type: string; id: string; attributes: JsonObject; version?: string }>;
    }
  ): Promise<{ objects: SavedObjectWire[] }>;
  /**
   * Replaces `type.SavedObjectsClientContract.delete` (42 plugins) and
   * `type.ISavedObjectsRepository.delete` (7 plugins).
   */
  delete(params: SoBase & { type: string; id: string; force?: boolean }): Promise<void>;
  /** Replaces `type.SavedObjectsClientContract.bulkDelete` (14 plugins). */
  bulkDelete(
    params: SoBase & { objects: Array<{ type: string; id: string }>; force?: boolean }
  ): Promise<{
    statuses: Array<{ type: string; id: string; success: boolean; error?: JsonObject }>;
  }>;
}

const so = (summary: string, replaces: Array<{ api: string; plugins: number }>) => ({
  summary,
  replaces,
  since: '1.0' as const,
  scope: 'any' as const,
});

export const SAVED_OBJECTS_CLIENT_MODULE = defineModule<SavedObjectsClientHostCalls, None, None>({
  name: 'savedObjects.client',
  side: 'server',
  version: '1.0',
  status: 'being_implemented',
  kinds: ['host_calls'],
  owner: '@elastic/kibana-core',
  description: 'Saved objects CRUD as the current user or, with a permission, internally.',
  contributions: {},
  hostCalls: {
    get: so('Get 1 object.', [
      { api: 'type.SavedObjectsClientContract.get', plugins: 55 },
      { api: 'type.ISavedObjectsRepository.get', plugins: 11 },
    ]),
    bulkGet: so('Get several objects.', [
      { api: 'type.SavedObjectsClientContract.bulkGet', plugins: 28 },
    ]),
    resolve: so('Resolve 1 object with alias handling.', [
      { api: 'type.SavedObjectsClientContract.resolve', plugins: 17 },
    ]),
    find: so('Find objects.', [
      { api: 'type.SavedObjectsClientContract.find', plugins: 53 },
      { api: 'type.ISavedObjectsRepository.find', plugins: 15 },
    ]),
    findPage: so('Point-in-time iteration by page.', [
      { api: 'type.SavedObjectsClientContract.createPointInTimeFinder', plugins: 24 },
      { api: 'type.ISavedObjectsRepository.createPointInTimeFinder', plugins: 8 },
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
  },
  callbacks: {},
  permissions: [
    {
      name: 'savedObjects.internal',
      summary: 'Use saved objects as the internal user (createInternalRepository).',
    },
  ],
  coveredWithoutOperation: [
    {
      api: 'core.start.savedObjects.getScopedClient',
      plugins: 52,
      how: 'The request scope is the client.',
    },
    {
      api: 'core.start.savedObjects.createInternalRepository',
      plugins: 50,
      how: '`as: internal` with the savedObjects.internal permission.',
    },
    {
      api: 'core.requestContext.savedObjects.client',
      plugins: 49,
      how: 'The request scope is the client.',
    },
    {
      api: 'core.requestContext.savedObjects.getClient',
      plugins: 17,
      how: 'The request scope is the client; hidden types are listed in the manifest.',
    },
    { api: 'core.start.savedObjects.getUnsafeInternalClient', plugins: 16, how: '`as: internal`.' },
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
      api: 'type.SavedObjectsClientContract.openPointInTimeForType',
      plugins: 5,
      reason: 'findPage covers point-in-time iteration.',
    },
    {
      api: 'type.ISavedObjectsRepository.incrementCounter',
      plugins: 4,
      reason: '1.1 candidate; usage counters cover the common use.',
    },
  ],
});
