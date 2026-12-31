/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { ISavedObjectsRepository, SavedObjectsClientContract } from '@kbn/core/server';
import {
  PlatformSdkError,
  type HostOperationId,
  type HostOperationTypes,
  type SavedObjectsActor,
  type SavedObjectsError,
  type SavedObjectsErrorCode,
} from '@kbn/platform-sdk';
import {
  defineOperation,
  type HostCallContext,
  type HostModule,
  type HostOperation,
} from './types';

export const SAVED_OBJECTS_INTERNAL_USER_PERMISSION = 'savedObjects.internalUser';

type Client = SavedObjectsClientContract | ISavedObjectsRepository;
type SoOperationId = Extract<HostOperationId, `savedObjects_client_v1_${string}`>;

/**
 * savedObjects.client@1.0. Every operation takes `as`:
 * - `currentUser` (request scopes only): Kibana's scoped client for the end user, with the plugin's
 *   own hidden types included. The security and spaces extensions apply as for any Kibana route.
 * - `internalUser` (needs `savedObjects.internalUser`): an internal repository built for the
 *   plugin's own types. Any other type is refused, visible or hidden.
 * Saved objects outcomes (not found, conflict, forbidden...) are data, `{ error }`; anything else
 * is an SDK error. Options are copied field by field, so only the documented ones reach core.
 */
export const savedObjectsModule: HostModule = {
  name: 'savedObjects.client',
  version: '1.0',
  operations: [
    soOperation(
      'savedObjects_client_v1_get',
      (body) => [body.type],
      (client, body) =>
        client.get(str(body.type, 'type'), str(body.id, 'id'), pick(body, ['namespace']))
    ),
    soOperation(
      'savedObjects_client_v1_bulkGet',
      (body) => arr(body.objects, 'objects').map((o) => o?.type),
      (client, body) =>
        client.bulkGet(
          body.objects.map((o) => pick(o, ['type', 'id', 'namespaces', 'fields'])) as any,
          pick(body, ['namespace'])
        )
    ),
    soOperation(
      'savedObjects_client_v1_create',
      (body) => [body.type],
      (client, body) =>
        client.create(
          str(body.type, 'type'),
          obj(body.attributes, 'attributes'),
          pick(body, [
            'id',
            'overwrite',
            'version',
            'references',
            'namespace',
            'initialNamespaces',
            'refresh',
          ])
        )
    ),
    soOperation(
      'savedObjects_client_v1_bulkCreate',
      (body) => arr(body.objects, 'objects').map((o) => o?.type),
      (client, body) =>
        client.bulkCreate(
          body.objects.map((o) =>
            pick(o, ['type', 'attributes', 'id', 'version', 'references', 'initialNamespaces'])
          ) as any,
          pick(body, ['overwrite', 'namespace', 'refresh'])
        )
    ),
    soOperation(
      'savedObjects_client_v1_update',
      (body) => [body.type],
      (client, body) =>
        client.update(
          str(body.type, 'type'),
          str(body.id, 'id'),
          obj(body.attributes, 'attributes'),
          pick(body, ['version', 'references', 'mergeAttributes', 'upsert', 'namespace', 'refresh'])
        )
    ),
    soOperation(
      'savedObjects_client_v1_bulkUpdate',
      (body) => arr(body.objects, 'objects').map((o) => o?.type),
      (client, body) =>
        client.bulkUpdate(
          body.objects.map((o) =>
            pick(o, [
              'type',
              'id',
              'attributes',
              'version',
              'references',
              'namespace',
              'mergeAttributes',
            ])
          ) as any,
          pick(body, ['namespace', 'refresh'])
        )
    ),
    soOperation(
      'savedObjects_client_v1_delete',
      (body) => [body.type],
      async (client, body) => {
        await client.delete(
          str(body.type, 'type'),
          str(body.id, 'id'),
          pick(body, ['force', 'namespace', 'refresh'])
        );
        return {};
      }
    ),
    soOperation(
      'savedObjects_client_v1_bulkDelete',
      (body) => arr(body.objects, 'objects').map((o) => o?.type),
      (client, body) =>
        client.bulkDelete(
          body.objects.map((o) => pick(o, ['type', 'id'])) as any,
          pick(body, ['force', 'namespace', 'refresh'])
        )
    ),
    soOperation(
      'savedObjects_client_v1_find',
      (body) => typesOf(body.type),
      (client, body) =>
        client.find(
          pick(body, [
            'type',
            'page',
            'perPage',
            'sortField',
            'sortOrder',
            'fields',
            'search',
            'searchFields',
            'defaultSearchOperator',
            'filter',
            'hasReference',
            'namespaces',
            'pit',
            'searchAfter',
          ]) as any
        )
    ),
    soOperation(
      'savedObjects_client_v1_openPointInTime',
      (body) => typesOf(body.type),
      (client, body) =>
        client.openPointInTimeForType(body.type, pick(body, ['keepAlive', 'namespaces']))
    ),
    soOperation(
      'savedObjects_client_v1_closePointInTime',
      () => [],
      async (client, body) => {
        const result = await client.closePointInTime(str(body.id, 'id'));
        return { succeeded: result.succeeded };
      }
    ),
  ],
};

/**
 * 1 saved objects operation: checks `as` and the types, picks the client, runs `run` and turns
 * saved objects errors into outcomes.
 */
function soOperation<K extends SoOperationId>(
  operationId: K,
  typesIn: (body: HostOperationTypes[K]['request']) => unknown[],
  run: (client: Client, body: HostOperationTypes[K]['request']) => Promise<unknown>
): HostOperation {
  return defineOperation<K>({
    operationId,
    scope: (body) => (body?.as === 'currentUser' ? 'request' : 'any'),
    permission: (body) =>
      body?.as === 'internalUser' ? SAVED_OBJECTS_INTERNAL_USER_PERMISSION : undefined,
    handler: async (context, body) => {
      const as = actor(body?.as);
      const types = typesIn(body);
      const client = clientFor(context, as, types);
      try {
        const result = await run(client, body);
        return { result: JSON.parse(JSON.stringify(result ?? {})) } as never;
      } catch (error) {
        const outcome = toSavedObjectsError(error);
        if (outcome) return { error: outcome } as never;
        if (context.signal.aborted) {
          throw new PlatformSdkError('aborted', 'saved objects call was aborted');
        }
        throw error;
      }
    },
  });
}

function clientFor(
  { plugin, scope, services }: HostCallContext,
  as: SavedObjectsActor,
  types: unknown[]
): Client {
  const declared = plugin.manifest.contributes.savedObjectTypes ?? [];
  const ownTypes = declared.map((type) => type.name);
  for (const type of types) {
    if (typeof type !== 'string') {
      throw new PlatformSdkError('bad_request', 'saved object types must be strings');
    }
    if (as === 'internalUser' && !ownTypes.includes(type)) {
      throw new PlatformSdkError(
        'forbidden',
        `as internalUser, plugin "${plugin.id}" may only use its own saved object types (not "${type}")`
      );
    }
  }
  const savedObjects = services.coreStart().savedObjects;
  if (as === 'internalUser') {
    return savedObjects.createInternalRepository(ownTypes);
  }
  const ownHidden = declared.filter((type) => type.hidden).map((type) => type.name);
  return savedObjects.getScopedClient(scope.request!, { includedHiddenTypes: ownHidden });
}

function actor(value: unknown): SavedObjectsActor {
  if (value !== 'currentUser' && value !== 'internalUser') {
    throw new PlatformSdkError('bad_request', '"as" must be "currentUser" or "internalUser"');
  }
  return value;
}

/** A saved objects client error, or another Boom error with a 4xx/5xx status, as an outcome. */
export function toSavedObjectsError(error: any): SavedObjectsError | undefined {
  const statusCode = error?.output?.statusCode;
  if (error?.isBoom !== true || !Number.isInteger(statusCode)) return undefined;
  const message: string = error.output.payload?.message ?? error.message;
  return {
    code: codeFor(statusCode, message),
    statusCode,
    error: error.output.payload?.error ?? 'Error',
    message,
  };
}

function codeFor(statusCode: number, message: string): SavedObjectsErrorCode {
  switch (statusCode) {
    case 400:
      return message.startsWith('Unsupported saved object type') ? 'unsupportedType' : 'badRequest';
    case 401:
    case 403:
      return 'forbidden';
    case 404:
      return 'notFound';
    case 409:
      return 'conflict';
    case 413:
      return 'entityTooLarge';
    case 429:
      return 'tooManyRequests';
    case 503:
      return 'unavailable';
    default:
      return 'general';
  }
}

function typesOf(value: unknown): unknown[] {
  if (Array.isArray(value) && value.length > 0) return value;
  if (typeof value === 'string') return [value];
  throw new PlatformSdkError('bad_request', '"type" must be a string or a non-empty array');
}

function pick<T extends object>(value: T, keys: string[]): any {
  const picked: Record<string, unknown> = {};
  for (const key of keys) {
    if (Object.hasOwn(value ?? {}, key) && (value as any)[key] !== undefined) {
      picked[key] = (value as any)[key];
    }
  }
  return picked;
}

function str(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new PlatformSdkError('bad_request', `"${name}" must be a non-empty string`);
  }
  return value;
}

function obj(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PlatformSdkError('bad_request', `"${name}" must be an object`);
  }
  return value as Record<string, unknown>;
}

function arr<T>(value: T[] | undefined, name: string): T[] {
  if (!Array.isArray(value)) {
    throw new PlatformSdkError('bad_request', `"${name}" must be an array`);
  }
  return value;
}
