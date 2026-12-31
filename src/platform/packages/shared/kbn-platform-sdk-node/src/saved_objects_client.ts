/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type {
  HostOperationTypes,
  SavedObjectData,
  SavedObjectsActor,
  SavedObjectsBulkCreateRequest,
  SavedObjectsBulkDeleteRequest,
  SavedObjectsBulkGetRequest,
  SavedObjectsBulkUpdateRequest,
  SavedObjectsCreateRequest,
  SavedObjectsDeleteRequest,
  SavedObjectsFindRequest,
  SavedObjectsFindResult,
  SavedObjectsGetRequest,
  SavedObjectsOpenPointInTimeRequest,
  SavedObjectsOutcome,
  SavedObjectsUpdateRequest,
} from '@kbn/platform-sdk';
import { SavedObjectsClientError } from './saved_objects_error';

export { SavedObjectsClientError };

type SavedObjectsOperationId = Extract<
  keyof HostOperationTypes,
  `savedObjects_client_v1_${string}`
>;

/** Sends 1 savedObjects.client operation in the scope the client belongs to. */
export type SavedObjectsCall = <K extends SavedObjectsOperationId>(
  operationId: K,
  body: HostOperationTypes[K]['request']
) => Promise<HostOperationTypes[K]['response']>;

type Options<T> = Omit<T, 'as' | 'type' | 'id' | 'attributes' | 'objects'>;
type CreateOptions = Omit<SavedObjectsCreateRequest, 'as' | 'type' | 'attributes'>;

export interface SavedObjectsPointInTimeFinder<T> {
  /** Pages of results, until the last page. Closes the point in time after the last page. */
  find(): AsyncGenerator<SavedObjectsFindResult<T>>;
  /** Closes the point in time. Safe to call more than once. */
  close(): Promise<void>;
}

/**
 * The saved objects client of the TypeScript binding. Its methods follow core's
 * `SavedObjectsClientContract` (positional type, id and attributes; options last) so ported code
 * changes little. Every call is 1 host call in the scope; failures throw `SavedObjectsClientError`.
 */
export class SdkSavedObjectsClient {
  constructor(
    private readonly as: SavedObjectsActor,
    private readonly call: SavedObjectsCall
  ) {}

  async get<T = unknown>(
    type: string,
    id: string,
    options: Options<SavedObjectsGetRequest> = {}
  ): Promise<SavedObjectData<T>> {
    const outcome = await this.call('savedObjects_client_v1_get', {
      as: this.as,
      type,
      id,
      ...options,
    });
    return unwrap(outcome, { type, id }) as SavedObjectData<T>;
  }

  async bulkGet<T = unknown>(
    objects: SavedObjectsBulkGetRequest['objects'],
    options: Options<SavedObjectsBulkGetRequest> = {}
  ): Promise<{ saved_objects: Array<SavedObjectData<T>> }> {
    const outcome = await this.call('savedObjects_client_v1_bulkGet', {
      as: this.as,
      objects,
      ...options,
    });
    return unwrap(outcome) as { saved_objects: Array<SavedObjectData<T>> };
  }

  async create<T = unknown>(
    type: string,
    attributes: T,
    options: CreateOptions = {}
  ): Promise<SavedObjectData<T>> {
    const outcome = await this.call('savedObjects_client_v1_create', {
      as: this.as,
      type,
      attributes: attributes as Record<string, unknown>,
      ...options,
    });
    return unwrap(outcome, { type, id: options.id }) as SavedObjectData<T>;
  }

  async bulkCreate<T = unknown>(
    objects: SavedObjectsBulkCreateRequest['objects'],
    options: Options<SavedObjectsBulkCreateRequest> = {}
  ): Promise<{ saved_objects: Array<SavedObjectData<T>> }> {
    const outcome = await this.call('savedObjects_client_v1_bulkCreate', {
      as: this.as,
      objects,
      ...options,
    });
    return unwrap(outcome) as { saved_objects: Array<SavedObjectData<T>> };
  }

  async update<T = unknown>(
    type: string,
    id: string,
    attributes: Partial<T>,
    options: Options<SavedObjectsUpdateRequest> = {}
  ): Promise<SavedObjectData<Partial<T>>> {
    const outcome = await this.call('savedObjects_client_v1_update', {
      as: this.as,
      type,
      id,
      attributes: attributes as Record<string, unknown>,
      ...options,
    });
    return unwrap(outcome, { type, id }) as SavedObjectData<Partial<T>>;
  }

  async bulkUpdate<T = unknown>(
    objects: SavedObjectsBulkUpdateRequest['objects'],
    options: Options<SavedObjectsBulkUpdateRequest> = {}
  ): Promise<{ saved_objects: Array<SavedObjectData<Partial<T>>> }> {
    const outcome = await this.call('savedObjects_client_v1_bulkUpdate', {
      as: this.as,
      objects,
      ...options,
    });
    return unwrap(outcome) as { saved_objects: Array<SavedObjectData<Partial<T>>> };
  }

  async delete(
    type: string,
    id: string,
    options: Options<SavedObjectsDeleteRequest> = {}
  ): Promise<{}> {
    const outcome = await this.call('savedObjects_client_v1_delete', {
      as: this.as,
      type,
      id,
      ...options,
    });
    return unwrap(outcome, { type, id });
  }

  async bulkDelete(
    objects: SavedObjectsBulkDeleteRequest['objects'],
    options: Options<SavedObjectsBulkDeleteRequest> = {}
  ) {
    const outcome = await this.call('savedObjects_client_v1_bulkDelete', {
      as: this.as,
      objects,
      ...options,
    });
    return unwrap(outcome);
  }

  async find<T = unknown>(
    options: Omit<SavedObjectsFindRequest, 'as'>
  ): Promise<SavedObjectsFindResult<T>> {
    const outcome = await this.call('savedObjects_client_v1_find', { as: this.as, ...options });
    return unwrap(outcome) as SavedObjectsFindResult<T>;
  }

  async openPointInTimeForType(
    type: string | string[],
    options: Omit<SavedObjectsOpenPointInTimeRequest, 'as' | 'type'> = {}
  ): Promise<{ id: string }> {
    const outcome = await this.call('savedObjects_client_v1_openPointInTime', {
      as: this.as,
      type,
      ...options,
    });
    return unwrap(outcome);
  }

  async closePointInTime(id: string): Promise<{ succeeded: boolean }> {
    const outcome = await this.call('savedObjects_client_v1_closePointInTime', {
      as: this.as,
      id,
    });
    return unwrap(outcome);
  }

  /**
   * Pages through every match with a point in time and `searchAfter`, like core's
   * `createPointInTimeFinder`. Built from `openPointInTime`, `find` and `closePointInTime`, so
   * nothing stateful crosses the boundary.
   */
  createPointInTimeFinder<T = unknown>(
    findOptions: Omit<SavedObjectsFindRequest, 'as' | 'pit' | 'searchAfter' | 'page'>
  ): SavedObjectsPointInTimeFinder<T> {
    const keepAlive = '2m';
    const perPage = findOptions.perPage ?? 1000;
    let pitId: string | undefined;
    let open = false;

    const close = async () => {
      if (!open || pitId === undefined) return;
      open = false;
      await this.closePointInTime(pitId);
    };

    const client = this;
    async function* find(): AsyncGenerator<SavedObjectsFindResult<T>> {
      const pit = await client.openPointInTimeForType(findOptions.type, {
        keepAlive,
        ...(findOptions.namespaces ? { namespaces: findOptions.namespaces } : {}),
      });
      let currentPit = pit.id;
      pitId = currentPit;
      open = true;
      let searchAfter: SavedObjectsFindRequest['searchAfter'];
      while (open) {
        const page: SavedObjectsFindResult<T> = await client.find<T>({
          ...findOptions,
          sortField: findOptions.sortField ?? 'updated_at',
          sortOrder: findOptions.sortOrder ?? 'desc',
          perPage,
          pit: { id: currentPit, keepAlive },
          ...(searchAfter ? { searchAfter } : {}),
        });
        currentPit = page.pit_id ?? currentPit;
        pitId = currentPit;
        const last = page.saved_objects[page.saved_objects.length - 1] as
          | { sort?: SavedObjectsFindRequest['searchAfter'] }
          | undefined;
        searchAfter = last?.sort;
        const done = page.saved_objects.length < perPage || !searchAfter;
        if (page.saved_objects.length > 0) {
          yield page;
        }
        if (done) {
          await close();
        }
      }
    }

    return { find, close };
  }
}

function unwrap<T>(outcome: SavedObjectsOutcome<T>, object?: { type: string; id?: string }): T {
  if ('error' in outcome && outcome.error) {
    throw new SavedObjectsClientError(outcome.error, object);
  }
  return (outcome as { result: T }).result;
}
