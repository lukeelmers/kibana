/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { JsonSchemaObject, JsonValue, None } from '../types';
import { defineModule } from '../types';

/**
 * uiSettings@1
 *
 * Advanced settings are declared as data and read per scope. Server-side reads are already async
 * in Kibana (`IUiSettingsClient.get` returns a promise), so the port is mechanical. The setting's
 * validation schema, a `@kbn/config-schema` object today, becomes JSON Schema.
 *
 * Reads are batched: 1 call returns several keys, because rule executors and route handlers often
 * read 3 to 5 settings in a row. The scope decides whose settings are read: the space of the scope
 * and, for user-scoped settings, the scope's user. `scope: 'global'` reads global settings.
 */

export interface UiSettingDeclaration {
  /** Setting key, e.g. `observability:enableInspectEsQueries`. Unique across Kibana. */
  key: string;
  /** Default value. */
  value: JsonValue;
  name: string;
  description: string;
  category: string[];
  type?:
    | 'json'
    | 'markdown'
    | 'number'
    | 'select'
    | 'boolean'
    | 'string'
    | 'array'
    | 'image'
    | 'color';
  options?: Array<string | number>;
  optionLabels?: Record<string, string>;
  /** JSON Schema the value is validated with (replaces `schema`). */
  schema: JsonSchemaObject;
  requiresPageReload?: boolean;
  readonly?: boolean;
  sensitive?: boolean;
  order?: number;
  /** `global` replaces `registerGlobal`. */
  scope?: 'namespace' | 'global';
  /** Settings shown only in these solution views. */
  solutionViews?: string[];
  technicalPreview?: boolean;
  deprecation?: { message: string; docLinksKey: string };
}

export interface UiSettingsContributions {
  /** Owned by `uiSettings`. Core registry. */
  uiSettings: UiSettingDeclaration[];
}

export interface UiSettingsGetParams {
  keys: string[];
  /** Defaults to `namespace` (the scope's space). */
  scope?: 'namespace' | 'global';
}

export interface UiSettingsSetParams {
  changes: Record<string, JsonValue>;
  scope?: 'namespace' | 'global';
}

export interface UiSettingsHostCalls {
  /**
   * Values of several settings, user value or default. Unknown keys are absent from the result.
   *
   * Replaces `type.IUiSettingsClient.get` (48 plugins) on the clients from
   * `core.requestContext.uiSettings.client` (35 plugins) and
   * `core.start.uiSettings.asScopedToClient` (33 plugins).
   */
  get(params: UiSettingsGetParams): Promise<{ values: Record<string, JsonValue> }>;
  /**
   * Every setting value visible in the scope.
   *
   * Replaces `type.IUiSettingsClient.getAll` (6 plugins).
   */
  getAll(params: {
    scope?: 'namespace' | 'global';
  }): Promise<{ values: Record<string, JsonValue> }>;
  /**
   * Values the user changed, without defaults.
   *
   * Replaces `type.IUiSettingsClient.getUserProvided` (2 plugins).
   */
  getUserProvided(params: {
    scope?: 'namespace' | 'global';
  }): Promise<{ values: Record<string, { userValue: JsonValue; isOverridden?: boolean }> }>;
  /**
   * Writes settings as the current user (request scope); authorization as in the settings API.
   *
   * Replaces `type.IUiSettingsClient.set` (4 plugins) and `type.IUiSettingsClient.setMany`
   * (2 plugins).
   */
  set(params: UiSettingsSetParams): Promise<void>;
}

export const UI_SETTINGS_MODULE = defineModule<UiSettingsHostCalls, None, UiSettingsContributions>({
  name: 'uiSettings',
  side: 'server',
  version: '1.0',
  status: 'specified',
  kinds: ['manifest', 'host_calls'],
  owner: '@elastic/kibana-core',
  description: 'Declare advanced settings as data and read them per scope.',
  contributions: {
    uiSettings: {
      summary: 'Advanced setting declarations with JSON Schema validation.',
      replaces: [
        { api: 'core.setup.uiSettings.register', plugins: 41 },
        { api: 'core.setup.uiSettings.registerGlobal', plugins: 7 },
      ],
      since: '1.0',
    },
  },
  hostCalls: {
    get: {
      summary: 'Values of several settings.',
      replaces: [
        { api: 'type.IUiSettingsClient.get', plugins: 48 },
        { api: 'core.requestContext.uiSettings.client', plugins: 35 },
        { api: 'core.start.uiSettings.asScopedToClient', plugins: 33 },
      ],
      since: '1.0',
      scope: 'any',
    },
    getAll: {
      summary: 'Every setting value.',
      replaces: [{ api: 'type.IUiSettingsClient.getAll', plugins: 6 }],
      since: '1.0',
      scope: 'any',
    },
    getUserProvided: {
      summary: 'User-changed values only.',
      replaces: [{ api: 'type.IUiSettingsClient.getUserProvided', plugins: 2 }],
      since: '1.0',
      scope: 'any',
    },
    set: {
      summary: 'Write settings as the current user.',
      replaces: [
        { api: 'type.IUiSettingsClient.set', plugins: 4 },
        { api: 'type.IUiSettingsClient.setMany', plugins: 2 },
      ],
      since: '1.0',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  coveredWithoutOperation: [
    {
      api: 'core.start.uiSettings.globalAsScopedToClient',
      plugins: 8,
      how: "get with scope: 'global'.",
    },
    {
      api: 'core.requestContext.uiSettings.globalClient',
      plugins: 2,
      how: "get with scope: 'global'.",
    },
  ],
  omitted: [],
  notes: [
    'In a background scope there is no space: reads return defaults and global values, as the internal client does today.',
  ],
});
