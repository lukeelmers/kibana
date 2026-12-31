/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { None } from '../types';
import { defineModule } from '../types';

/**
 * spaces@1
 *
 * The space id is already in every request scope envelope (`scope.space`), which covers
 * `getSpaceId` and `spaceIdToNamespace` without a round trip (the namespace is the space id, or
 * `undefined` for `default`, a local helper). Host calls cover the space object and listing
 * spaces as the current user.
 */

export interface SpaceWire {
  id: string;
  name: string;
  description?: string;
  color?: string;
  initials?: string;
  imageUrl?: string;
  disabledFeatures: string[];
  solution?: 'es' | 'oblt' | 'security' | 'classic';
  /** Project routing for cross-project search, when set. */
  projectRouting?: string;
}

export interface SpacesHostCalls {
  /**
   * The space of the request scope.
   *
   * Replaces `plugin.spaces.start.spacesService.getActiveSpace` (14 plugins).
   */
  getActiveSpace(params: Record<string, never>): Promise<{ space: SpaceWire }>;
  /**
   * Spaces the current user can see, with the purpose filter of the spaces client.
   *
   * Replaces `plugin.spaces.start.spacesService.createSpacesClient` (8 plugins).
   */
  getSpaces(params: {
    purpose?: 'any' | 'copySavedObjectsIntoSpace' | 'shareSavedObjectsIntoSpace';
  }): Promise<{
    spaces: SpaceWire[];
  }>;
  /**
   * One space by id, if the current user can see it.
   *
   * Replaces `plugin.spaces.start.spacesService.createSpacesClient` (8 plugins).
   */
  getSpace(params: { id: string }): Promise<{ space: SpaceWire }>;
}

export const SPACES_MODULE = defineModule<SpacesHostCalls, None, None>({
  name: 'spaces',
  side: 'server',
  version: '1.0',
  status: 'specified',
  kinds: ['host_calls'],
  owner: '@elastic/kibana-security',
  description: 'Active space and space metadata; the space id rides in every request scope.',
  contributions: {},
  hostCalls: {
    getActiveSpace: {
      summary: 'Space of the request scope.',
      replaces: [{ api: 'plugin.spaces.start.spacesService.getActiveSpace', plugins: 14 }],
      since: '1.0',
      scope: 'request',
    },
    getSpaces: {
      summary: 'Spaces the user can see.',
      replaces: [{ api: 'plugin.spaces.start.spacesService.createSpacesClient', plugins: 8 }],
      since: '1.0',
      scope: 'request',
    },
    getSpace: {
      summary: 'One space by id.',
      replaces: [{ api: 'plugin.spaces.start.spacesService.createSpacesClient', plugins: 8 }],
      since: '1.0',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    { api: 'plugin.spaces.start.spacesService', plugins: 7, how: 'The module itself.' },
    { api: 'plugin.spaces.start.spacesService.getSpaceId', plugins: 3, how: 'scope.space.' },
    {
      api: 'plugin.spaces.start.spacesService.spaceIdToNamespace',
      plugins: 3,
      how: 'Local helper over scope.space.',
    },
    { api: 'plugin.spaces.setup.spacesService', plugins: 2, how: 'The module itself.' },
  ],
  omitted: [
    {
      api: 'plugin.spaces.setup.spacesClient.registerClientWrapper',
      plugins: 1,
      reason: 'Security wraps the spaces client in-process.',
    },
  ],
  notes: [
    'The audit undercounts spaces: reading the space from the KibanaRequest is a blind spot. Those call sites become scope.space.',
  ],
});
