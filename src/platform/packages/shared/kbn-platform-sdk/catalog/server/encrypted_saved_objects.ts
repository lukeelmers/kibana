/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { None } from '../types';
import type { SavedObjectData, SavedObjectsError } from './saved_objects';
import { defineModule } from '../types';

/**
 * encryptedSavedObjects@1
 *
 * Encrypted types are declared as data. The encryption key never leaves Kibana. Writes go through
 * savedObjects.client@1 with `as: 'currentUser'` or `as: 'internalUser'`. The host applies the
 * encryption extension on both, as the scoped and internal clients do today. Decrypted reads are a
 * host call behind a permission.
 *
 * Decrypted values cross the process boundary. That is the point of the call (a connector needs its
 * secrets). The permission is scoped to types the plugin declares itself, which is stricter than
 * today. 2 plugins cross that line now. task_manager_dependencies registers task_manager types, and
 * stack_connectors decrypts the actions `action` type. Both stay out of scope for 1.0, or the owner
 * grants the type through an explicit grant list (proposed).
 *
 * Source: `encrypted_saved_objects/server/crypto/encrypted_saved_object_type_definition.ts`.
 */

export interface EncryptedTypeDeclaration {
  /** A saved object type the same plugin declares in `savedObjectTypes`. */
  type: string;
  /**
   * Top-level attribute keys to encrypt. Dotted keys are rejected at registration (`:129`).
   *
   * `dangerouslyExposeValue: true` returns the decrypted value on plain savedObjects.client reads
   * as well. No production type uses it today, so 1.0 may refuse it.
   */
  attributesToEncrypt: Array<string | { key: string; dangerouslyExposeValue: boolean }>;
  /**
   * Top-level attribute keys bound into the additional authenticated data (AAD) next to the object
   * descriptor (`namespace`, `type`, `id`). Unset means no attributes, so the AAD is the
   * descriptor alone (`shouldBeIncludedInAAD`, `:226-232`). Keys must not overlap
   * `attributesToEncrypt` (`:167-181`) and dotted keys are rejected (`:136`). There is no exclude
   * list.
   */
  attributesToIncludeInAAD?: string[];
  /**
   * Whether the host rejects caller-supplied ids that are not UUIDs. Defaults to `true` (`:198`).
   * 8 plugins set `false` today: actions, alerting, alerting_v2, fleet, security, streams, secrets
   * and task_manager_dependencies.
   */
  enforceRandomId?: boolean;
}

/**
 * Proposed. An encryption change at a model version, as data. Replaces `createModelVersion({
 * inputType, outputType, modelVersion, shouldTransformIfDecryptionFails })`. Today that wraps a
 * model version with at least 1 change in a decrypt, transform and re-encrypt step. Mapping
 * changes in the wrapped version are dropped, so mappings stay in the savedObjectTypes
 * declaration. A transform that needs code still requires a Kibana shell.
 */
export interface EncryptedModelVersionDeclaration {
  type: string;
  modelVersion: number;
  input: Omit<EncryptedTypeDeclaration, 'type'>;
  output: Omit<EncryptedTypeDeclaration, 'type'>;
  /** Run the change even when decryption of the input fails. Defaults to `false`. */
  shouldTransformIfDecryptionFails?: boolean;
}

export interface EncryptedSavedObjectsContributions {
  /** Owned by `encryptedSavedObjects`. Extension point `encryptedSavedObjects.EncryptedType`. */
  encryptedTypes: EncryptedTypeDeclaration[];
  /** Proposed. Owned by `encryptedSavedObjects`. */
  encryptedModelVersions: EncryptedModelVersionDeclaration[];
}

export interface GetDecryptedParams {
  type: string;
  id: string;
  /** Space of the object. Unset means the default space, as `getDecryptedAsInternalUser` today. */
  namespace?: string;
}

export interface FindDecryptedPageParams {
  /** 1 or more of the plugin's own encrypted types. */
  type: string[];
  /** KQL as a string. Today callers pass a string or a KueryNode. */
  filter?: string;
  /** Spaces to search. Unset means the default space. `['*']` means all spaces. */
  namespaces?: string[];
  perPage?: number;
  /** Opaque cursor from the previous page. The host keeps the point in time open. */
  cursor?: string;
}

export interface EncryptedSavedObjectsHostCalls {
  /**
   * Reads 1 object of the plugin's own encrypted type with attributes decrypted, as the internal
   * user. Needs the `encryptedSavedObjects.decrypt` permission.
   *
   * Errors are `notFound` (404), `badRequest` (400, the type is not encrypted) and an error with
   * `encryptionError: true` when decryption fails.
   *
   * Replaces `type.encryptedSavedObjects:getClient.getDecryptedAsInternalUser` on the client from
   * `plugin.encryptedSavedObjects.start.getClient`.
   */
  getDecrypted(
    params: GetDecryptedParams
  ): Promise<{ result: SavedObjectData; error?: undefined } | { error: SavedObjectsError }>;
  /**
   * Iterates decrypted objects of the plugin's own encrypted types by page. An object that fails
   * to decrypt comes back with `error.encryptionError: true`, as the point-in-time finder does
   * today.
   *
   * Replaces `type.encryptedSavedObjects:getClient.createPointInTimeFinderDecryptedAsInternalUser`.
   */
  findDecryptedPage(
    params: FindDecryptedPageParams
  ): Promise<{ saved_objects: SavedObjectData[]; total: number; cursor?: string }>;
  /**
   * Whether an encryption key is configured. `true` in dev mode, where Kibana generates a key.
   * Objects written under a key now listed in `keyRotation.decryptionOnlyKeys` still decrypt.
   *
   * Replaces `plugin.encryptedSavedObjects.setup.canEncrypt`.
   */
  canEncrypt(params: Record<string, never>): Promise<{ canEncrypt: boolean }>;
}

export const ENCRYPTED_SAVED_OBJECTS_MODULE = defineModule<
  EncryptedSavedObjectsHostCalls,
  None,
  EncryptedSavedObjectsContributions
>({
  name: 'encryptedSavedObjects',
  side: 'server',
  version: '1.0',
  status: 'specified',
  kinds: ['manifest', 'host_calls'],
  owner: '@elastic/kibana-security',
  description: 'Encrypted type declarations; decrypted reads of own types with a permission.',
  contributions: {
    encryptedTypes: {
      summary: 'Encrypted saved object type declarations.',
      replaces: [
        { api: 'plugin.encryptedSavedObjects.setup.registerType', plugins: 14 },
        { api: 'plugin.encryptedSavedObjects.setup.createMigration', plugins: 3 },
      ],
      since: '1.0',
      extensionPoint: 'encryptedSavedObjects.EncryptedType',
    },
    encryptedModelVersions: {
      summary: 'Encryption changes at a model version, as data.',
      replaces: [{ api: 'plugin.encryptedSavedObjects.setup.createModelVersion', plugins: 1 }],
      since: '1.0',
    },
  },
  hostCalls: {
    getDecrypted: {
      summary: 'Read 1 object decrypted.',
      replaces: [
        { api: 'type.encryptedSavedObjects:getClient.getDecryptedAsInternalUser', plugins: 6 },
        { api: 'plugin.encryptedSavedObjects.start.getClient', plugins: 14 },
      ],
      since: '1.0',
      scope: 'any',
      permission: 'encryptedSavedObjects.decrypt',
    },
    findDecryptedPage: {
      summary: 'Iterate decrypted objects by page.',
      replaces: [
        {
          api: 'type.encryptedSavedObjects:getClient.createPointInTimeFinderDecryptedAsInternalUser',
          plugins: 1,
        },
      ],
      since: '1.0',
      scope: 'any',
      permission: 'encryptedSavedObjects.decrypt',
    },
    canEncrypt: {
      summary: 'Whether an encryption key is configured.',
      replaces: [{ api: 'plugin.encryptedSavedObjects.setup.canEncrypt', plugins: 13 }],
      since: '1.0',
      scope: 'any',
    },
  },
  callbacks: {},
  permissions: [
    {
      name: 'encryptedSavedObjects.decrypt',
      summary: "Read the plugin's own encrypted types with attributes decrypted.",
    },
  ],
  coveredWithoutOperation: [
    {
      api: 'plugin.encryptedSavedObjects.start.isEncryptionError',
      plugins: 2,
      how: 'Error envelope with encryptionError: true (proposed field on SavedObjectsError).',
    },
  ],
  omitted: [],
  notes: [
    'Partial updates. Today an update that touches an AAD attribute without resending every encrypted attribute leaves an object that no longer decrypts (`saved_objects/update.ts:326-341`). The host refuses such an update with badRequest. Decrypt, merge and re-encrypt on the host is the alternative, at the cost of a read per write.',
    'An internal repository created without the encryption extension writes plaintext today. The SDK has no such path, so every write is encrypted.',
    'Migration functions on encrypted types (createMigration with a function) need the plugin to keep a Kibana shell until model version transforms are a callback.',
    'Grep counts for getDecryptedAsInternalUser (about 15 files) and the point-in-time finder (5 files) are higher than the plugin counts above, because the audit counts plugins and contract usages only.',
  ],
});
