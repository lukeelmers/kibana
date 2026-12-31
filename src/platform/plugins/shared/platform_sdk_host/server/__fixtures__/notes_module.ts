/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { PlatformSdkError, moduleOperationPath, type OperationDescriptor } from '@kbn/platform-sdk';
import type { HostModule, HostOperation } from '../host_api/modules/types';

/**
 * A test-only module served at 2 majors side by side, ported from the version skew experiment's
 * scratch `savedObjects.client` 2.0. It is the documented pattern for a breaking change:
 * - major 1: `get` takes `{ type, id }` and answers `{ result }`;
 * - major 2: `get` takes `{ ref: { type, id } }` and answers `{ object }`, implemented as an
 *   adapter over the major 1 handler, so both majors share 1 implementation;
 * - each major has its own operation id and path (`example_notes_v<major>_get`,
 *   `/v1/example.notes@<major>/get`); the catalog (here `servedNotesVersions`) lists 1 version per
 *   major, newest first; dropping a major is removing it from that list.
 */
export const NOTES_MODULE = 'example.notes';

/* eslint-disable @kbn/compat/typescript-naming-convention -- keys are operation ids */
export const NOTES_OPERATIONS = {
  example_notes_v1_get: {
    operationId: 'example_notes_v1_get',
    method: 'POST',
    path: moduleOperationPath(NOTES_MODULE, 1, 'get'),
    module: { name: NOTES_MODULE, major: 1 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
  example_notes_v2_get: {
    operationId: 'example_notes_v2_get',
    method: 'POST',
    path: moduleOperationPath(NOTES_MODULE, 2, 'get'),
    module: { name: NOTES_MODULE, major: 2 },
    auth: 'secret_and_scope',
    scope: 'any',
  },
} as const satisfies Record<string, OperationDescriptor>;
/* eslint-enable @kbn/compat/typescript-naming-convention */

const notes: Record<string, { title: string }> = { a: { title: 'first' } };

const getV1: HostOperation = {
  operationId: 'example_notes_v1_get' as never,
  scope: 'any',
  handler: (_context, body: any) => {
    const note = Object.hasOwn(notes, body?.id) ? notes[body.id] : undefined;
    if (body?.type !== 'note' || !note) throw new PlatformSdkError('not_found', 'no such note');
    return { result: { type: 'note', id: body.id, attributes: note } } as never;
  },
};

const getV2: HostOperation = {
  operationId: 'example_notes_v2_get' as never,
  scope: 'any',
  handler: async (context, body: any) => {
    const { result } = (await getV1.handler(context, {
      type: body?.ref?.type,
      id: body?.ref?.id,
    } as never)) as any;
    return { object: result } as never;
  },
};

export const notesModule: HostModule = { name: NOTES_MODULE, operations: [getV2, getV1] };

/** The table the dispatcher reads descriptors from: the real host operations plus these. */
export function notesOperationTable<T extends Record<string, OperationDescriptor>>(base: T) {
  return { ...base, ...NOTES_OPERATIONS };
}
