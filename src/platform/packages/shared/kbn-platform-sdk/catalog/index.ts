/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * The API surface catalog of the platform SDK: typed interfaces for every capability module a
 * plugin may use across the process boundary, with the Kibana APIs each operation replaces.
 * Specification only. See SURFACE.md for the reasoning and catalog.json for the machine-readable
 * form.
 */

export * from './types';
export { CATALOG_MODULES, catalogStructure } from './registry';
export type {
  BrowserIsSameRealm,
  CheckedBrowserInterfaces,
  CheckedContributions,
  CheckedServerInterfaces,
  ContributionsAreSerializable,
  ServerIsSerializable,
} from './serializability';

export * as implemented from './server/implemented';
export * as savedObjects from './server/saved_objects';
export * as tasks from './server/tasks';
export * as telemetry from './server/telemetry';
export * as featureFlags from './server/feature_flags';
export * as uiSettings from './server/ui_settings';
export * as featuresPrivileges from './server/features_privileges';
export * as capabilities from './server/capabilities';
export * as spaces from './server/spaces';
export * as securityAuthz from './server/security_authz';
export * as encryptedSavedObjects from './server/encrypted_saved_objects';
export * as actionsConnectorTypes from './server/actions_connector_types';
export * as alertingRuleTypes from './server/alerting_rule_types';
export * as alertingRules from './server/alerting_rules';
export * as agenticExtensions from './server/agentic_extensions';
export * as httpOutbound from './server/http_outbound';
export * as inference from './server/inference';
export * as eventLog from './server/event_log';
export * as shareLocators from './server/share_locators';
export * as dataViews from './server/data_views';
export * as embeddableDefinitions from './server/embeddable_definitions';
export * as expressionsFunctions from './server/expressions_functions';

export * as browserLive from './browser/live';
export * as browserConfig from './browser/config';
export * as browserHttp from './browser/http';
export * as browserNotifications from './browser/notifications';
export * as browserChrome from './browser/chrome';
export * as browserApplication from './browser/application';
export * as browserUiSettings from './browser/ui_settings';
export * as browserRendering from './browser/rendering';
export * as browserAnalytics from './browser/analytics';
export * as browserPlatformState from './browser/platform_state';
export * as browserOverlays from './browser/overlays';
export * as browserShareLocators from './browser/share_locators';
export * as browserRegistries from './browser/registries';
