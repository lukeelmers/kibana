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
export const SAVED_OBJECTS_READ_TYPES_PERMISSION = 'savedObjects.readTypes';
export const SAVED_OBJECTS_WRITE_TYPES_PERMISSION = 'savedObjects.writeTypes';

/** Open point in time ids kept per plugin; the oldest is forgotten past this. */
const MAX_TRACKED_PITS = 1000;

type Client = SavedObjectsClientContract | ISavedObjectsRepository;
type SoOperationId = Extract<HostOperationId, `savedObjects_client_v${number}_${string}`>;

/**
 * savedObjects.client@1.1. Every operation takes `as`:
 * - `currentUser` (request scopes only): Kibana's scoped client for the end user, with the plugin's
 *   own hidden types included. The security and spaces extensions apply as for any Kibana route.
 *   Only the plugin's own types, plus (1.1) the types its manifest lists in
 *   `savedObjectTypeAccess.read` (read operations, needs `savedObjects.readTypes`) and
 *   `savedObjectTypeAccess.write` (all operations, needs `savedObjects.writeTypes`).
 * - `internalUser` (needs `savedObjects.internalUser`): an internal repository built for the
 *   plugin's own types. Any other type is refused, visible or hidden.
 * Saved objects outcomes (not found, conflict, forbidden...) are data, `{ error }`; anything else
 * is an SDK error. Unknown top-level fields are `400 bad_request`; options are copied field by
 * field, so only the documented ones reach core. A point in time can only be used or closed by the
 * plugin that opened it.
 */
export const savedObjectsModule: HostModule = {
  name: 'savedObjects.client',
  operations: [
    soOperation(
      'savedObjects_client_v1_get',
      'read',
      ['as', 'type', 'id', 'namespace'],
      (body) => [body.type],
      (client, body) =>
        client.get(str(body.type, 'type'), str(body.id, 'id'), pick(body, ['namespace']))
    ),
    soOperation(
      'savedObjects_client_v1_bulkGet',
      'read',
      ['as', 'objects', 'namespace'],
      (body) => arr(body.objects, 'objects').map((o) => o?.type),
      (client, body) =>
        client.bulkGet(
          body.objects.map((o) => pick(o, ['type', 'id', 'namespaces', 'fields'])) as any,
          pick(body, ['namespace'])
        )
    ),
    soOperation(
      'savedObjects_client_v1_create',
      'write',
      [
        'as',
        'type',
        'attributes',
        'id',
        'overwrite',
        'version',
        'references',
        'namespace',
        'initialNamespaces',
        'refresh',
      ],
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
      'write',
      ['as', 'objects', 'overwrite', 'namespace', 'refresh'],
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
      'write',
      [
        'as',
        'type',
        'id',
        'attributes',
        'version',
        'references',
        'mergeAttributes',
        'upsert',
        'namespace',
        'refresh',
      ],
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
      'write',
      ['as', 'objects', 'namespace', 'refresh'],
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
      'write',
      ['as', 'type', 'id', 'force', 'namespace', 'refresh'],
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
      'write',
      ['as', 'objects', 'force', 'namespace', 'refresh'],
      (body) => arr(body.objects, 'objects').map((o) => o?.type),
      (client, body) =>
        client.bulkDelete(
          body.objects.map((o) => pick(o, ['type', 'id'])) as any,
          pick(body, ['force', 'namespace', 'refresh'])
        )
    ),
    soOperation(
      'savedObjects_client_v1_find',
      'read',
      [
        'as',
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
      ],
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
      'read',
      ['as', 'type', 'keepAlive', 'namespaces'],
      (body) => typesOf(body.type),
      (client, body) =>
        client.openPointInTimeForType(body.type, pick(body, ['keepAlive', 'namespaces']))
    ),
    soOperation(
      'savedObjects_client_v1_closePointInTime',
      'read',
      ['as', 'id'],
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
  kind: 'read' | 'write',
  fields: string[],
  typesIn: (body: HostOperationTypes[K]['request']) => unknown[],
  run: (client: Client, body: HostOperationTypes[K]['request']) => Promise<unknown>
): HostOperation {
  return defineOperation<K>({
    operationId,
    scope: (body) => (body?.as === 'currentUser' ? 'request' : 'any'),
    permission: (body) =>
      body?.as === 'internalUser' ? SAVED_OBJECTS_INTERNAL_USER_PERMISSION : undefined,
    handler: async (context, body) => {
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        throw new PlatformSdkError('bad_request', 'the body must be an object');
      }
      const unknown = Object.keys(body).filter((key) => !fields.includes(key));
      if (unknown.length > 0) {
        throw new PlatformSdkError('bad_request', `unknown fields: ${unknown.join(', ')}`);
      }
      const as = actor(body.as);
      const types = typesIn(body);
      const client = clientFor(context, as, types, kind);
      checkPit(context, operationId, body);
      try {
        const result = await run(client, body);
        trackPit(context, operationId, body, result);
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

/** The types a plugin may use as `currentUser` for a read or a write operation. */
export function accessibleTypes(plugin: HostCallContext['plugin'], kind: 'read' | 'write') {
  const own = (plugin.manifest.contributes.savedObjectTypes ?? []).map((type) => type.name);
  const access = plugin.manifest.savedObjectTypeAccess ?? {};
  const write = plugin.hasPermission(SAVED_OBJECTS_WRITE_TYPES_PERMISSION)
    ? (access.write ?? [])
    : [];
  const read =
    kind === 'read' && plugin.hasPermission(SAVED_OBJECTS_READ_TYPES_PERMISSION)
      ? (access.read ?? [])
      : [];
  return [...new Set([...own, ...write, ...read])];
}

function clientFor(
  { plugin, scope, services }: HostCallContext,
  as: SavedObjectsActor,
  types: unknown[],
  kind: 'read' | 'write'
): Client {
  const declared = plugin.manifest.contributes.savedObjectTypes ?? [];
  const ownTypes = declared.map((type) => type.name);
  const allowed = as === 'internalUser' ? ownTypes : accessibleTypes(plugin, kind);
  for (const type of types) {
    if (typeof type !== 'string') {
      throw new PlatformSdkError('bad_request', 'saved object types must be strings');
    }
    if (!allowed.includes(type)) {
      throw new PlatformSdkError(
        'forbidden',
        as === 'internalUser'
          ? `as internalUser, plugin "${plugin.id}" may only use its own saved object types (not "${type}")`
          : `plugin "${plugin.id}" may not ${kind} saved object type "${type}": it is not its own ` +
              `type and not listed in savedObjectTypeAccess.${kind === 'read' ? 'read or .write' : 'write'} ` +
              `(with the savedObjects.${kind === 'read' ? 'readTypes' : 'writeTypes'} permission)`
      );
    }
  }
  const savedObjects = services.coreStart().savedObjects;
  if (as === 'internalUser') {
    return savedObjects.createInternalRepository(ownTypes);
  }
  const ownHidden = declared.filter((type) => type.hidden).map((type) => type.name);
  const foreign = allowed.filter((type) => !ownTypes.includes(type));
  const registry = foreign.length > 0 ? savedObjects.getTypeRegistry() : undefined;
  const hidden = [...ownHidden, ...foreign.filter((type) => registry!.isHidden(type))];
  return savedObjects.getScopedClient(scope.request!, { includedHiddenTypes: hidden });
}

/** Point in time ids each plugin opened and has not closed. */
const openPits = new Map<string, Set<string>>();

function checkPit(context: HostCallContext, operationId: SoOperationId, body: any) {
  const id =
    operationId === 'savedObjects_client_v1_closePointInTime'
      ? body.id
      : operationId === 'savedObjects_client_v1_find'
        ? body.pit?.id
        : undefined;
  if (id === undefined) return;
  if (!openPits.get(context.plugin.id)?.has(id)) {
    throw new PlatformSdkError(
      'forbidden',
      `point in time is not one plugin "${context.plugin.id}" opened (or it was closed)`
    );
  }
}

function trackPit(context: HostCallContext, operationId: SoOperationId, body: any, result: any) {
  let pits = openPits.get(context.plugin.id);
  if (operationId === 'savedObjects_client_v1_openPointInTime' && typeof result?.id === 'string') {
    if (!pits) openPits.set(context.plugin.id, (pits = new Set()));
    pits.add(result.id);
    if (pits.size > MAX_TRACKED_PITS) pits.delete(pits.values().next().value!);
  } else if (operationId === 'savedObjects_client_v1_closePointInTime') {
    pits?.delete(body.id);
  } else if (operationId === 'savedObjects_client_v1_find' && body.pit?.id) {
    // Elasticsearch may return a new id for the same point in time.
    const next = result?.pit_id;
    if (typeof next === 'string' && next !== body.pit.id && pits) pits.add(next);
  }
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
