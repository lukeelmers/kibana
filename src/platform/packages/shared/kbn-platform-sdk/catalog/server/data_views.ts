/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { JsonObject, None } from '../types';
import { defineModule } from '../types';

/**
 * dataViews@1 (redesign)
 *
 * Today `dataViewsServiceFactory(soClient, esClient, request)` builds a stateful
 * `DataViewsService` in the caller's process, over the caller's clients. It returns `DataView`
 * class instances with methods (`getFieldByName`, `getIndexPattern`, `toSpec`) and a field list
 * that lazily refreshes through field caps. None of that crosses a boundary.
 *
 * Redesign: data views cross as `DataViewSpec`, the plain object `dataView.toSpec()` already
 * produces. Kibana keeps the service, the saved object type, field caps caching and runtime field
 * handling. The runtime ships a read-only local `DataView` view over a spec for the synchronous
 * lookups (fields by name, the index pattern string, the time field), so read-only call sites port
 * mechanically. Writes and field refresh are host calls.
 *
 * Before (transform, create data view for a destination index):
 *
 *     const dataViewsService = await dataViews.dataViewsServiceFactory(
 *       savedObjects.getScopedClient(req), elasticsearch.client.asScoped(req).asCurrentUser, req);
 *     await dataViewsService.createAndSave({ title: destIndex, timeFieldName, runtimeFieldMap }, false, true);
 *
 * After:
 *
 *     await sdk.dataViews.create({
 *       spec: { title: destIndex, timeFieldName, runtimeFieldMap }, persist: true });
 *
 * Cost to plugin authors: call sites that only read (find a data view, look up fields, get the
 * index pattern) change the factory call to `get` or `find` plus the local view. Call sites that
 * mutate a `DataView` instance and save it (add runtime field, set field format) rewrite to `update`
 * with a spec patch. The audit counts 19 plugins with a contract usage of the factory. A grep finds
 * 38 non-test server files in about 25 plugins (5 files in the data plugin). The audit misses
 * call sites that reach the factory through a helper.
 *
 * Beyond the 7 core operations, callers use `getDataViewLazy` and `findLazy` (mapped to `get`/`find`
 * without fields), `createDataViewLazy`, `getIdsWithTitle` (mapped to `find`),
 * `defaultDataViewExists` (mapped to `getDefault`) and `createSavedObject` (mapped to `create`).
 *
 * Principals. About 7 call sites build the service over internal clients (entity_store, osquery,
 * serverless_search, serverless_vectordb, security_solution, timelines), and 5 pass
 * `byPassCapabilities = true` (workflows, cases, cloud_security_posture, osquery, timelines). Every
 * operation takes `as`, and `internalUser` needs the `dataViews.internalUser` permission, which
 * also skips the capability check.
 *
 * Where it does not fit. Pass-through consumers hand a `DataViewsService` to other in-process code:
 * alerting executor services (`getDataViews`), data search and aggs services (esaggs, eql), SLO
 * scoped clients, the security request context, logs_shared `LogViewsClient`, and the infra and
 * metrics_data_access adapters. They need a service object, so they stay in process or rewrite to
 * these host calls.
 */

/** `DataViewSpec` as data. Fields are keyed by name, as `toSpec()` produces. */
export interface DataViewSpecWire {
  id?: string;
  title: string;
  name?: string;
  timeFieldName?: string;
  sourceFilters?: Array<{ value: string }>;
  fields?: Record<string, JsonObject>;
  runtimeFieldMap?: Record<string, JsonObject>;
  fieldFormats?: Record<string, JsonObject>;
  fieldAttrs?: Record<string, JsonObject>;
  allowNoIndex?: boolean;
  allowHidden?: boolean;
  namespaces?: string[];
  version?: string;
}

interface Actor {
  /** Defaults to `currentUser`. `internalUser` needs `dataViews.internalUser`. */
  as?: 'currentUser' | 'internalUser';
}

export interface DataViewsHostCalls {
  /**
   * One data view by id, with fields.
   *
   * Replaces `plugin.dataViews.start.dataViewsServiceFactory` (19 plugins) for `get`.
   */
  get(
    params: Actor & { id: string; refreshFields?: boolean; withFields?: boolean }
  ): Promise<{ dataView: DataViewSpecWire }>;
  /**
   * Data views whose title matches, without fields unless asked.
   *
   * Replaces `plugin.dataViews.start.dataViewsServiceFactory` (19 plugins) for `find` and
   * `getIdsWithTitle`.
   */
  find(params: Actor & { search?: string; size?: number; withFields?: boolean }): Promise<{
    dataViews: DataViewSpecWire[];
  }>;
  /**
   * Default data view of the scope's space.
   *
   * Replaces `plugin.dataViews.start.dataViewsServiceFactory` (19 plugins) for `getDefault`,
   * `getDefaultId` and `defaultDataViewExists`.
   */
  getDefault(params: Actor): Promise<{ dataView: DataViewSpecWire | null }>;
  /**
   * Creates a data view, saved when `persist` is true (`createAndSave`). Today `createAndSave` also
   * makes the new view the space default when there is none
   * (`data_views/common/data_views/data_views.ts:1256-1265`). `makeDefault: false` turns that off.
   *
   * Replaces `plugin.dataViews.start.dataViewsServiceFactory` (19 plugins) for `create` and
   * `createAndSave`.
   */
  create(
    params: Actor & {
      spec: DataViewSpecWire;
      persist: boolean;
      overwrite?: boolean;
      makeDefault?: boolean;
    }
  ): Promise<{
    dataView: DataViewSpecWire;
  }>;
  /**
   * Applies a spec patch to a saved data view (`updateSavedObject`).
   *
   * Replaces `plugin.dataViews.start.dataViewsServiceFactory` (19 plugins) for mutations.
   */
  update(
    params: Actor & {
      id: string;
      patch: Partial<DataViewSpecWire>;
      refreshFields?: boolean;
    }
  ): Promise<{
    dataView: DataViewSpecWire;
  }>;
  /**
   * Deletes a saved data view.
   *
   * Replaces `plugin.dataViews.start.dataViewsServiceFactory` (19 plugins) for `delete`.
   */
  delete(params: Actor & { id: string }): Promise<void>;
  /**
   * Fields for an index pattern without a saved data view (`getFieldsForWildcard`).
   *
   * Replaces `plugin.dataViews.start.dataViewsServiceFactory` (19 plugins) for field lookups.
   */
  getFieldsForWildcard(
    params: Actor & {
      pattern: string;
      metaFields?: string[];
      allowNoIndex?: boolean;
    }
  ): Promise<{
    fields: JsonObject[];
  }>;
}

const dv = (summary: string) => ({
  summary,
  replaces: [{ api: 'plugin.dataViews.start.dataViewsServiceFactory', plugins: 19 }],
  since: '1.0' as const,
  scope: 'any' as const,
  redesign: 'dataViewsServiceFactory',
  permission: 'dataViews.internalUser',
});

export const DATA_VIEWS_MODULE = defineModule<DataViewsHostCalls, None, None>({
  name: 'dataViews',
  side: 'server',
  version: '1.0',
  status: 'redesign',
  kinds: ['host_calls', 'local_lib'],
  owner: '@elastic/kibana-discover',
  description: 'Data views as specs through host calls, with a local read-only view.',
  contributions: {},
  hostCalls: {
    get: dv('One data view by id.'),
    find: dv('Find data views.'),
    getDefault: dv('Default data view.'),
    create: dv('Create a data view.'),
    update: dv('Patch a data view.'),
    delete: dv('Delete a data view.'),
    getFieldsForWildcard: dv('Fields for a pattern.'),
  },
  callbacks: {},
  permissions: [
    {
      name: 'dataViews.internalUser',
      summary: 'Use data views as the internal user, without the capability check.',
    },
  ],
  coveredWithoutOperation: [
    {
      api: 'plugin.data.start.indexPatterns.dataViewsServiceFactory',
      plugins: 3,
      how: 'Same host calls (legacy alias of the factory).',
      redesign: 'dataViewsServiceFactory',
    },
  ],
  omitted: [],
});
