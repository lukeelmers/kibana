/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { PluginManifest, SavedObjectAttributeSchema } from '@kbn/platform-sdk';
import { sourceVolumeEventType } from '../lib/telemetry/source_volume_event';

/**
 * Everything Kibana registers for nightshiftSources, as data. Kept by hand next to the code it
 * describes; `manifest.test.ts` checks it against the route repository and the saved object type.
 *
 * The artifact's manifest file, `platform_sdk_manifest.json`, is generated from this module
 * (`process_entry.ts --print-manifest`): Kibana reads that file at setup and the process serves
 * this module, and the host checks they are the same artifact by hash. A test keeps them equal.
 */

const read = { authz: { requiredPrivileges: ['read_nightshift'] } };
const manageAndConfigure = {
  authz: { requiredPrivileges: ['manage_nightshift', 'configure_nightshift'] },
};

const sourcePath = '/internal/nightshift/sources/{sourceId}';

const string = (maxLength?: number): SavedObjectAttributeSchema => ({
  type: 'string',
  ...(maxLength !== undefined ? { maxLength } : {}),
});

const attributesV1 = {
  type: 'object' as const,
  properties: {
    title: string(),
    description: string(),
    tags: { type: 'array' as const, items: string(64), maxItems: 20 },
    esql: string(),
    slug: string(64),
    // $.nightshift.sources. (21) + space id (256) + . + slug (64)
    view_name: string(342),
    enabled: { type: 'boolean' as const },
    created_by: string(),
    created_at: string(),
    updated_at: string(),
    esql_updated_at: string(),
  },
  required: [
    'title',
    'tags',
    'esql',
    'slug',
    'view_name',
    'enabled',
    'created_by',
    'created_at',
    'updated_at',
    'esql_updated_at',
  ],
};

const attributesV2 = {
  ...attributesV1,
  properties: {
    ...attributesV1.properties,
    type: { type: 'string' as const, enum: ['logs', 'metrics', 'traces', 'unknown'] },
  },
  required: [...attributesV1.required, 'type'],
};

const titleMapping = { type: 'keyword', ignore_above: 1024, fields: { text: { type: 'text' } } };

export const manifest: PluginManifest = {
  id: 'nightshiftSources',
  version: '1.0.0',
  protocol: 1,
  needs: {
    'http.routes': '1.0',
    elasticsearch: '1.2',
    'savedObjects.types': '1.0',
    'savedObjects.client': '1.0',
    tasks: '1.0',
    telemetry: '1.0',
    featureFlags: '1.0',
    contract: '1.0',
  },
  // indices.analyze and ES|QL view writes run as kibana_system, and metering runs as kibana_system
  // with the task's user as secondary authorization; the volume task lists the sources of every
  // space with an internal repository, and is scheduled with the user's credentials.
  permissions: ['elasticsearch.internalUser', 'savedObjects.internalUser', 'tasks.userCredentials'],
  events: ['featureFlags.changed'],
  contributes: {
    routes: [
      {
        id: 'listSources',
        method: 'get',
        path: '/internal/nightshift/sources',
        access: 'internal',
        security: read,
        options: {
          summary: 'List nightshift sources',
          description: 'Returns the sources defined in the current space, sorted by title.',
        },
      },
      {
        id: 'listRecommendedSources',
        method: 'get',
        path: '/internal/nightshift/sources/_recommendations',
        access: 'internal',
        security: read,
        options: {
          summary: 'List recommended nightshift sources',
          description: 'Returns the preset sources the current space does not have yet.',
        },
      },
      {
        id: 'createSource',
        method: 'post',
        path: '/internal/nightshift/sources',
        access: 'internal',
        security: manageAndConfigure,
        options: {
          summary: 'Create a nightshift source',
          description:
            'Validates the ES|QL query (FROM, optionally narrowed by WHERE, targeting one kind of data), stores the source and creates its ES|QL view.',
        },
      },
      {
        id: 'validateSourceQuery',
        method: 'post',
        path: '/internal/nightshift/sources/_validate',
        access: 'internal',
        security: manageAndConfigure,
        options: {
          summary: 'Validate a nightshift source query',
          description:
            'Runs the checks create runs on the ES|QL query, as the calling user, without storing anything. A structurally invalid query, or one whose output has no `@timestamp` date column, comes back with `valid: false` and the reason.',
        },
      },
      {
        id: 'getSource',
        method: 'get',
        path: sourcePath,
        access: 'internal',
        security: read,
        options: {
          summary: 'Get a nightshift source',
          description:
            'Returns one source with the health of its ES|QL view, including whether the view still resolves.',
        },
      },
      {
        id: 'updateSource',
        method: 'put',
        path: sourcePath,
        access: 'internal',
        security: manageAndConfigure,
        options: {
          summary: 'Update a nightshift source',
          description:
            'Replaces title, description, tags and ES|QL, re-validates the query (including that it targets one kind of data) and re-creates the ES|QL view. Sending the current values repairs a missing or drifted view.',
        },
      },
      {
        id: 'deleteSource',
        method: 'delete',
        path: sourcePath,
        access: 'internal',
        security: manageAndConfigure,
        options: {
          summary: 'Delete a nightshift source',
          description:
            'Deletes the ES|QL view (a missing view is ignored), then the source so a failed view delete stays retryable.',
        },
      },
      {
        id: 'enableSource',
        method: 'post',
        path: `${sourcePath}/_enable`,
        access: 'internal',
        security: manageAndConfigure,
        options: {
          summary: 'Enable a nightshift source',
          description:
            'Marks the source as enabled. Engines pick the flag up on their next reconcile.',
        },
      },
      {
        id: 'disableSource',
        method: 'post',
        path: `${sourcePath}/_disable`,
        access: 'internal',
        security: manageAndConfigure,
        options: {
          summary: 'Disable a nightshift source',
          description:
            'Marks the source as disabled. Engines pick the flag up on their next reconcile.',
        },
      },
    ],
    savedObjectTypes: [
      {
        name: 'nightshift-source',
        namespaceType: 'single',
        hidden: true,
        mappings: {
          dynamic: false,
          properties: {
            title: titleMapping,
            enabled: { type: 'boolean' },
            view_name: { type: 'keyword', ignore_above: 1024 },
          },
        },
        management: { importableAndExportable: false },
        modelVersions: {
          '1': { changes: [], schemas: { attributes: attributesV1 } },
          '2': { changes: [], schemas: { attributes: attributesV2 } },
          '3': {
            changes: [{ type: 'mappings_addition', addedMappings: { title: titleMapping } }],
            schemas: { attributes: attributesV2 },
          },
        },
      },
    ],
    tasks: [
      {
        type: 'nightshiftSources:sourceVolumeTelemetry',
        title: 'Nightshift Sources - daily volume telemetry',
        description:
          'Reports the data volume each configured nightshift source matched over the past 24 hours via EBT.',
        timeout: '10m',
        maxAttempts: 1,
        cost: 'normal',
        priority: 'maintenance',
      },
    ],
    telemetryEvents: [
      {
        eventType: sourceVolumeEventType.eventType,
        schema: sourceVolumeEventType.schema as unknown as Record<string, unknown>,
      },
    ],
    featureFlags: [{ key: 'nightshift.multiSpace.enabled', type: 'boolean', fallback: false }],
    // The setup/start contract other Kibana plugins use (see plugin.ts).
    contractMethods: [
      { name: 'sourcesClient.validateQuery', scope: 'request' },
      { name: 'sourcesClient.create', scope: 'request' },
      { name: 'sourcesClient.update', scope: 'request' },
      { name: 'sourcesClient.get', scope: 'request' },
      { name: 'sourcesClient.assertReadable', scope: 'request' },
      { name: 'sourcesClient.list', scope: 'request' },
      { name: 'sourcesClient.delete', scope: 'request' },
      { name: 'sourcesClient.setEnabled', scope: 'request' },
      { name: 'sourcesClient.getHealth', scope: 'request' },
      { name: 'scheduleSourceVolumeTask', scope: 'request' },
      { name: 'removeSourceVolumeTask', scope: 'background' },
    ],
    contractEvents: [{ name: 'sourceChanged' }],
  },
};
