/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { JsonObject, JsonSchemaObject, None } from '../types';
import { defineModule } from '../types';

/**
 * embeddable.definitions@1 (redesign)
 *
 * `registerEmbeddableServerDefinition(type, { title, getSchema, getTransforms })` gives the
 * dashboard REST API a zod schema for OpenAPI and validation, and synchronous `transformIn` and
 * `transformOut` functions that convert between API state and stored state and move saved object
 * references. Dashboard calls them for every panel on every dashboard read and write.
 *
 * Redesign, in 2 tiers:
 * 1. Data only (most types). The schema becomes JSON Schema. Reference handling, which is what most
 *    transforms do, becomes declarative: JSON Pointers to the fields that hold saved object ids.
 *    Dashboard extracts and injects references itself. No callback, no round trip.
 * 2. Custom transforms. A type that renames or reshapes state declares `transforms: true` and
 *    implements `transformPanels`, a batched callback: dashboard sends all panels of 1 type in 1
 *    dashboard in 1 call.
 *
 * Before (dashboard_markdown):
 *
 *     plugins.embeddable.registerEmbeddableServerDefinition(MARKDOWN_EMBEDDABLE_TYPE, {
 *       title: 'Markdown', getSchema: () => markdownEmbeddableSchema, getTransforms });
 *
 * After (manifest):
 *
 *     "embeddableTypes": [{ "type": "DASHBOARD_MARKDOWN", "title": "Markdown",
 *       "schema": { ...JSON Schema generated from markdownEmbeddableSchema... },
 *       "references": [{ "pointer": "/savedObjectId", "type": "markdown", "name": "savedObjectRef" }] }]
 *
 * Cost: to plugin authors, generating JSON Schema from zod (a build step; zod 4 emits JSON Schema
 * natively) and replacing reference transforms with pointers. To dashboard, making the transform
 * path async and batched for tier 2 types, which is a change in the dashboard REST handlers, and a
 * latency cost per dashboard read that contains tier 2 panels. Drilldown transforms (passed into
 * `getTransforms` today) need the same treatment by the drilldowns owner.
 */

export interface EmbeddableReference {
  /** JSON Pointer into the panel state, e.g. `/savedObjectId`. A `/-` segment means every array item. */
  pointer: string;
  type: string;
  name: string;
}

export interface EmbeddableTypeDeclaration {
  type: string;
  title: string;
  schema: JsonSchemaObject;
  pinnedSchema?: JsonSchemaObject;
  references?: EmbeddableReference[];
  /** Call `transformPanels` for state conversion beyond references. */
  transforms?: boolean;
}

export interface EmbeddableContributions {
  /** Extension point `embeddable.EmbeddableServerDefinition`. */
  embeddableTypes: EmbeddableTypeDeclaration[];
  /**
   * Legacy visualization types whose saved objects are read only. Extension point
   * `visualizations.ReadOnlyVisType`.
   *
   * Replaces `plugin.visualizations.setup.registerReadOnlyVisType` (10 plugins). The audit
   * classifies it `needs_redesign`, but the call takes 1 string (`registerReadOnlyVisType('gauge')`),
   * so it is data as it stands.
   */
  readOnlyVisTypes: string[];
}

export interface TransformPanelsInput {
  type: string;
  direction: 'in' | 'out';
  panels: Array<{
    panelId: string;
    state: JsonObject;
    references?: Array<{ type: string; id: string; name: string }>;
  }>;
}

export interface TransformPanelsResult {
  panels: Array<{
    panelId: string;
    state: JsonObject;
    references?: Array<{ type: string; id: string; name: string }>;
  }>;
}

export interface EmbeddableCallbacks {
  /**
   * Converts the panels of 1 type in 1 dashboard between API state and stored state.
   *
   * Replaces `getTransforms` of definitions registered with
   * `plugin.embeddable.setup.registerEmbeddableServerDefinition` (16 plugins).
   */
  transformPanels(input: TransformPanelsInput): Promise<TransformPanelsResult>;
}

export const EMBEDDABLE_DEFINITIONS_MODULE = defineModule<
  None,
  EmbeddableCallbacks,
  EmbeddableContributions
>({
  name: 'embeddable.definitions',
  side: 'server',
  version: '1.0',
  status: 'redesign',
  kinds: ['manifest', 'callbacks'],
  owner: '@elastic/kibana-dashboards',
  description: 'Embeddable schemas and reference pointers as data; batched transform callback.',
  contributions: {
    embeddableTypes: {
      summary: 'Embeddable type schemas and references.',
      replaces: [
        { api: 'plugin.embeddable.setup.registerEmbeddableServerDefinition', plugins: 16 },
      ],
      since: '1.0',
      extensionPoint: 'embeddable.EmbeddableServerDefinition',
      redesign: 'embeddableServerDefinitions',
    },
    readOnlyVisTypes: {
      summary: 'Read-only legacy visualization types.',
      replaces: [{ api: 'plugin.visualizations.setup.registerReadOnlyVisType', plugins: 10 }],
      since: '1.0',
      extensionPoint: 'visualizations.ReadOnlyVisType',
    },
  },
  hostCalls: {},
  callbacks: {
    transformPanels: {
      summary: 'Batched state transform for 1 type in 1 dashboard.',
      replaces: [
        { api: 'plugin.embeddable.setup.registerEmbeddableServerDefinition', plugins: 16 },
      ],
      since: '1.0',
      scope: 'request',
      redesign: 'embeddableServerDefinitions',
    },
  },
  permissions: [],
  omitted: [
    {
      api: 'plugin.embeddable.setup.registerLegacyPersistableState',
      plugins: 5,
      reason:
        'Legacy migrations of by-value panels run inside dashboard saved object migrations; they stay in Kibana.',
    },
    {
      api: 'plugin.embeddable.setup.registerDrilldown',
      plugins: 3,
      reason:
        'Drilldowns are a UI concept with server transforms; follows once embeddable transforms are batched.',
    },
  ],
});
