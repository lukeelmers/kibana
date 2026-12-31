/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { None } from '../types';
import type { SavedObjectWire } from './saved_objects';
import { defineModule } from '../types';

/**
 * encryptedSavedObjects@1
 *
 * Encrypted types are declared as data (which attributes are encrypted, which are part of the AAD).
 * The encryption key never leaves Kibana. Writes go through savedObjects.client@1, where the
 * host encrypts declared attributes transparently, as the ESO wrapper does today. Decrypted reads
 * are a host call that needs a permission, and only for types the plugin itself declares.
 *
 * Decrypted values cross the process boundary. That is the point of the call (a connector needs
 * its secrets), and it is why the permission is scoped to the plugin's own types.
 */

export interface EncryptedTypeDeclaration {
  /** A saved object type the same plugin declares in `savedObjectTypes`. */
  type: string;
  attributesToEncrypt: Array<string | { key: string; dangerouslyExposeValue: boolean }>;
  /** Attributes included in the additional authenticated data. Defaults to all others. */
  attributesToIncludeInAAD?: string[];
  /** Model version keyed encryption changes, as data (`createModelVersion` today). */
  modelVersions?: Record<
    string,
    { attributesToEncrypt?: string[]; attributesToIncludeInAAD?: string[] }
  >;
}

export interface EncryptedSavedObjectsContributions {
  /** Owned by `encryptedSavedObjects`. Extension point `encryptedSavedObjects.EncryptedType`. */
  encryptedTypes: EncryptedTypeDeclaration[];
}

export interface GetDecryptedParams {
  type: string;
  id: string;
  /** Space of the object. Defaults to the scope's space. */
  namespace?: string;
}

export interface EncryptedSavedObjectsHostCalls {
  /**
   * Reads 1 object of the plugin's own encrypted type with attributes decrypted, as the internal
   * user. Needs the `encryptedSavedObjects.decrypt` permission.
   *
   * Replaces `type.encryptedSavedObjects:getClient.getDecryptedAsInternalUser` (6 plugins) on the
   * client from `plugin.encryptedSavedObjects.start.getClient` (14 plugins).
   */
  getDecrypted(params: GetDecryptedParams): Promise<{ object: SavedObjectWire }>;
  /**
   * Iterates decrypted objects of the plugin's own encrypted type by page.
   *
   * Replaces `type.encryptedSavedObjects:getClient.createPointInTimeFinderDecryptedAsInternalUser`
   * (1 plugin).
   */
  findDecryptedPage(params: {
    type: string;
    filter?: string;
    perPage?: number;
    cursor?: string;
  }): Promise<{ saved_objects: SavedObjectWire[]; cursor?: string }>;
  /**
   * Whether an encryption key is configured.
   *
   * Replaces `plugin.encryptedSavedObjects.setup.canEncrypt` (13 plugins).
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
        { api: 'plugin.encryptedSavedObjects.setup.createModelVersion', plugins: 1 },
      ],
      since: '1.0',
      extensionPoint: 'encryptedSavedObjects.EncryptedType',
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
      how: 'Error envelope with details.encryptionError.',
    },
  ],
  omitted: [],
  notes: [
    'Migration functions on encrypted types (createMigration with a function) need the plugin to keep a Kibana shell until model version backfills are a callback.',
  ],
});
