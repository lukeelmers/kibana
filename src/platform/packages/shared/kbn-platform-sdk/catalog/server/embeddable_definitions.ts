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
 * Ground truth: `EmbeddableServerDefinition` in
 * `src/platform/plugins/shared/embeddable/server/embeddable_transforms/types.ts:48-108`. Beyond the
 * schema and transforms it has `getPinnedSchema` (controls options_list and range_slider),
 * `getComparators` (maps only, consumed by dashboard `areEqual`), `getReplacementPanel`
 * (visualizations only) and `throwOnUnmappedPanel` (lens only). `getTransforms` and `getSchema`
 * take drilldown registry inputs. The transforms are synchronous today.
 *
 * Callers: dashboard (`dashboard/server/api/transforms/`), canvas
 * (`canvas/server/embeddable/transform_workpad_in.ts` and `transform_workpad_out.ts`), and lens
 * content management (`lens/server/content_management/lens_storage.ts`).
 *
 * Redesign, in 2 tiers:
 * 1. Data only. The schema becomes JSON Schema. Reference handling becomes declarative: JSON
 *    Pointers to the fields that hold saved object ids, which the container removes from stored
 *    state and turns into references. No callback, no round trip. Today 2 of 29 production types
 *    have no transforms (custom_content and the APM service map). If the container applied the
 *    legacy title, time range and drilldown conversions generically, as dashboard already does for
 *    types without a transformOut (`transform_panels_out.ts:108-113`), about 3 would qualify.
 * 2. Custom transforms, the main path (about 27 of 29 types). A type that renames or reshapes state
 *    declares `transforms: true` and implements `transformPanels`, a batched callback: the
 *    container sends all panels of 1 type in 1 dashboard or workpad in 1 call. Most of these run
 *    legacy field normalizers on read.
 *
 * Before (dashboard_markdown, `dashboard_markdown/server/embeddable/transforms/`):
 *
 *     plugins.embeddable.registerEmbeddableServerDefinition(MARKDOWN_EMBEDDABLE_TYPE, {
 *       title: 'Markdown', getSchema: () => markdownEmbeddableSchema, getTransforms });
 *
 * `transformIn` strips `ref_id` from stored state and emits a `savedObjectRef` reference of type
 * `markdown` (`get_transform_in.ts:23-34`). `transformOut` renames the legacy `hidePanelTitles` to
 * `hide_title` and re-adds `ref_id` (`get_transform_out.ts:21-33`). So markdown is tier 2 today,
 * and tier 1 only with generic title conversion in the container.
 *
 * After (manifest, assuming generic title conversion):
 *
 *     "embeddableTypes": [{ "type": "DASHBOARD_MARKDOWN", "title": "Markdown",
 *       "schema": { ...JSON Schema generated from markdownEmbeddableSchema... },
 *       "references": [{ "pointer": "/ref_id", "type": "markdown", "name": "savedObjectRef" }] }]
 *
 * Cost: to plugin authors, generating JSON Schema from zod (a build step; zod 4 emits JSON Schema
 * natively) and moving transforms behind the callback. To dashboard and canvas, making the
 * transform path async and batched, which is a change in their REST handlers, and a latency cost
 * per read that contains tier 2 panels. Drilldown transforms need the same treatment by the
 * drilldowns owner. Comparators and replacement panels are callbacks below. `throwOnUnmappedPanel`
 * is dead today: the registry passes it through only when it is a boolean
 * (`embeddable_transforms/registry.ts:65`) and lens supplies a function. It is not carried over.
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
  /** Call `comparePanels` for state equality (`getComparators` today, maps only). */
  comparators?: boolean;
  /** Call `replacementPanels` on read (`getReplacementPanel` today, visualizations only). */
  replacementPanels?: boolean;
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
  /**
   * References of the container (dashboard or workpad). `transformOut` needs them for by-value
   * panels stored before 7.12, whose references live on the container.
   */
  containerReferences?: Array<{ type: string; id: string; name: string }>;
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
  /** Proposed. Whether 2 panel states of 1 type are equal, for unsaved changes detection. */
  comparePanels(input: {
    type: string;
    pairs: Array<{ a: JsonObject; b: JsonObject }>;
  }): Promise<{ equal: boolean[] }>;
  /** Proposed. Panels to show in place of stored panels the type can no longer render. */
  replacementPanels(input: {
    type: string;
    panels: Array<{ panelId: string; state: JsonObject }>;
  }): Promise<{ panels: Array<{ panelId: string; type: string; state: JsonObject } | null> }>;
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
    comparePanels: {
      summary: 'Batched state equality for 1 type.',
      replaces: [],
      since: '1.0',
      scope: 'request',
    },
    replacementPanels: {
      summary: 'Batched replacement panels for 1 type.',
      replaces: [],
      since: '1.0',
      scope: 'request',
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
