/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { z } from '@kbn/zod/v4';
import type { CapabilityManifest } from './define_capability';
import type { DocumentResolver } from './document_resolver';
import type { ActionManifest } from './define_action';
import type { ActionHandler } from './action_handler';
import type { ActionUiProvider } from './action_ui';
import type { CapabilityDoc } from './define_capability';
import type { CapabilityQueryResult } from './capability_view_props';

export type AnyCapability = CapabilityManifest<string, z.ZodRawShape>;

/** Loads the code that draws a capability. Only the browser has any. */
export type CapabilityViewLoader = () => Promise<{ default: unknown }>;

export type AnyAction = ActionManifest<string, z.ZodRawShape>;

/** How a primitive that shows data takes it: the props its query fills, and from what. */
export interface DataAdapter {
  fills: readonly string[];
  from: (result: CapabilityQueryResult, node: Record<string, unknown>) => Record<string, unknown>;
  /** What an app adds to the primitive's props beside its query, such as the actions of a menu. */
  props?: z.ZodRawShape;
}

interface Store {
  capabilities: Map<string, AnyCapability>;
  actions: Map<string, AnyAction>;
  actionHandlers: Map<string, ActionHandler>;
  actionUiProviders: Map<string, ActionUiProvider>;
  embeddableDocs: Map<string, CapabilityDoc>;
  /** A React context, made by the first that needs it. */
  actionUiContext?: unknown;
  views: Map<string, CapabilityViewLoader>;
  documentResolvers: DocumentResolver[];
  dataAdapters: Map<string, DataAdapter>;
}

/**
 * Where what is registered is kept. A package is bundled again into each plugin that uses it, so a
 * module level value would be one for each plugin and the registrations of one would not be seen by
 * another. The global symbol registry is the same for all of them, which is how the tokens of
 * Kibana's own dependency injection stay the same across plugins.
 */
const STORE_KEY = Symbol.for('@kbn/custom-app-registry/store');

export const getStore = (): Store => {
  const holder = globalThis as unknown as Record<symbol, Store | undefined>;
  const existing = holder[STORE_KEY];
  if (existing) return existing;
  const created: Store = {
    capabilities: new Map(),
    actions: new Map(),
    actionHandlers: new Map(),
    actionUiProviders: new Map(),
    embeddableDocs: new Map(),
    views: new Map(),
    documentResolvers: [],
    dataAdapters: new Map(),
  };
  holder[STORE_KEY] = created;
  return created;
};
