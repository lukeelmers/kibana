/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { AnyModuleSpec } from './types';

import {
  CONFIG_MODULE,
  ELASTICSEARCH_MODULE,
  HTTP_ROUTES_MODULE,
  IDENTITY_MODULE,
  LICENSING_MODULE,
  LOGGING_MODULE,
} from './server/implemented';
import { SAVED_OBJECTS_CLIENT_MODULE, SAVED_OBJECTS_TYPES_MODULE } from './server/saved_objects';
import { TASKS_MODULE } from './server/tasks';
import { TELEMETRY_MODULE } from './server/telemetry';
import { FEATURE_FLAGS_MODULE } from './server/feature_flags';
import { CONTRACT_MODULE } from './server/contract';
import { UI_SETTINGS_MODULE } from './server/ui_settings';
import { FEATURES_PRIVILEGES_MODULE } from './server/features_privileges';
import { CAPABILITIES_MODULE } from './server/capabilities';
import { SPACES_MODULE } from './server/spaces';
import { SECURITY_AUTHZ_MODULE } from './server/security_authz';
import { ENCRYPTED_SAVED_OBJECTS_MODULE } from './server/encrypted_saved_objects';
import { ACTIONS_CONNECTOR_TYPES_MODULE } from './server/actions_connector_types';
import { ALERTING_RULE_TYPES_MODULE } from './server/alerting_rule_types';
import { ALERTING_RULES_MODULE } from './server/alerting_rules';
import { AGENTIC_EXTENSIONS_MODULE } from './server/agentic_extensions';
import { HTTP_OUTBOUND_MODULE } from './server/http_outbound';
import { INFERENCE_MODULE } from './server/inference';
import { EVENT_LOG_MODULE } from './server/event_log';
import { SHARE_LOCATORS_MODULE } from './server/share_locators';
import { DATA_VIEWS_MODULE } from './server/data_views';
import { EMBEDDABLE_DEFINITIONS_MODULE } from './server/embeddable_definitions';
import { EXPRESSIONS_FUNCTIONS_MODULE } from './server/expressions_functions';

import { BROWSER_CONFIG_MODULE } from './browser/config';
import { BROWSER_HTTP_MODULE } from './browser/http';
import { BROWSER_NOTIFICATIONS_MODULE } from './browser/notifications';
import { BROWSER_CHROME_MODULE } from './browser/chrome';
import { BROWSER_APPLICATION_MODULE, BROWSER_CAPABILITIES_MODULE } from './browser/application';
import { BROWSER_UI_SETTINGS_MODULE } from './browser/ui_settings';
import {
  BROWSER_I18N_MODULE,
  BROWSER_RENDERING_MODULE,
  BROWSER_THEME_MODULE,
} from './browser/rendering';
import { BROWSER_ANALYTICS_MODULE } from './browser/analytics';
import {
  BROWSER_FEATURE_FLAGS_MODULE,
  BROWSER_IDENTITY_MODULE,
  BROWSER_LICENSING_MODULE,
  BROWSER_SPACES_MODULE,
} from './browser/platform_state';
import { BROWSER_OVERLAYS_MODULE } from './browser/overlays';
import { BROWSER_SHARE_LOCATORS_MODULE } from './browser/share_locators';
import { BROWSER_REGISTRIES_MODULE } from './browser/registries';

/** Every module in the catalog, server first, in the order SURFACE.md lists them. */
export const CATALOG_MODULES: readonly AnyModuleSpec[] = [
  // Implemented on the PoC branch (kibana-split-poc 632c41f97152).
  LOGGING_MODULE,
  CONFIG_MODULE,
  HTTP_ROUTES_MODULE,
  ELASTICSEARCH_MODULE,
  LICENSING_MODULE,
  IDENTITY_MODULE,
  SAVED_OBJECTS_TYPES_MODULE,
  SAVED_OBJECTS_CLIENT_MODULE,
  TASKS_MODULE,
  TELEMETRY_MODULE,
  FEATURE_FLAGS_MODULE,
  CONTRACT_MODULE,
  // Specified here.
  UI_SETTINGS_MODULE,
  FEATURES_PRIVILEGES_MODULE,
  CAPABILITIES_MODULE,
  SPACES_MODULE,
  SECURITY_AUTHZ_MODULE,
  ENCRYPTED_SAVED_OBJECTS_MODULE,
  ACTIONS_CONNECTOR_TYPES_MODULE,
  ALERTING_RULE_TYPES_MODULE,
  ALERTING_RULES_MODULE,
  AGENTIC_EXTENSIONS_MODULE,
  HTTP_OUTBOUND_MODULE,
  INFERENCE_MODULE,
  EVENT_LOG_MODULE,
  // Redesigns of needs_redesign APIs.
  SHARE_LOCATORS_MODULE,
  DATA_VIEWS_MODULE,
  EMBEDDABLE_DEFINITIONS_MODULE,
  EXPRESSIONS_FUNCTIONS_MODULE,
  // Browser.
  BROWSER_CONFIG_MODULE,
  BROWSER_HTTP_MODULE,
  BROWSER_NOTIFICATIONS_MODULE,
  BROWSER_CHROME_MODULE,
  BROWSER_APPLICATION_MODULE,
  BROWSER_CAPABILITIES_MODULE,
  BROWSER_UI_SETTINGS_MODULE,
  BROWSER_RENDERING_MODULE,
  BROWSER_THEME_MODULE,
  BROWSER_I18N_MODULE,
  BROWSER_ANALYTICS_MODULE,
  BROWSER_LICENSING_MODULE,
  BROWSER_FEATURE_FLAGS_MODULE,
  BROWSER_SPACES_MODULE,
  BROWSER_IDENTITY_MODULE,
  BROWSER_OVERLAYS_MODULE,
  BROWSER_SHARE_LOCATORS_MODULE,
  BROWSER_REGISTRIES_MODULE,
];

/** JSON form of the catalog without the audit join, as `scripts/build_catalog.js` reads it. */
export function catalogStructure() {
  return CATALOG_MODULES.map((m) => ({
    name: m.name,
    side: m.side,
    version: m.version,
    status: m.status,
    kinds: m.kinds,
    owner: m.owner,
    description: m.description,
    permissions: m.permissions.map((p) => p.name),
    events: m.events ?? [],
    contributions: Object.entries(m.contributions).map(([name, c]) => ({ name, ...c })),
    hostCalls: Object.entries(m.hostCalls).map(([name, o]) => ({ name, ...o })),
    callbacks: Object.entries(m.callbacks).map(([name, o]) => ({ name, ...o })),
    coveredWithoutOperation: m.coveredWithoutOperation ?? [],
    omitted: m.omitted,
    notes: m.notes ?? [],
  }));
}
