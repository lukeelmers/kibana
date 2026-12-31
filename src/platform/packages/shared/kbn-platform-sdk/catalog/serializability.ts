/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

/**
 * Type-level serializability test. This file has no runtime content; it fails type checking when
 * a host call or callback signature in the catalog contains a function, a class instance with
 * methods (Date, Map, Promise, Observable), a symbol, a bigint or `unknown`.
 *
 * Every interface a plugin and Kibana exchange across the boundary is listed here. Browser `*Live`
 * interfaces are the declared exceptions (see `browser/live.ts`) and are not listed. The
 * implemented modules use `unknown` for open payloads, so they are checked through
 * `InterfaceUnknownAsJson`, which still rejects functions and class instances.
 */

import type {
  Assert,
  InterfaceUnknownAsJson,
  IsJsonSerializable,
  IsSerializableInterface,
  JsonValue,
} from './types';

import type {
  ElasticsearchHostCalls,
  HttpRoutesCallbacks,
  IdentityHostCalls,
  LicensingHostCalls,
  LoggingHostCalls,
} from './server/implemented';
import type {
  SavedObjectsClientHostCalls,
  SavedObjectsTypesHostCalls,
} from './server/saved_objects';
import type { TasksCallbacks, TasksHostCalls } from './server/tasks';
import type { TelemetryCallbacks, TelemetryHostCalls } from './server/telemetry';
import type { FeatureFlagsHostCalls } from './server/feature_flags';
import type { UiSettingsHostCalls } from './server/ui_settings';
import type { FeaturesHostCalls } from './server/features_privileges';
import type { CapabilitiesCallbacks, CapabilitiesHostCalls } from './server/capabilities';
import type { SpacesHostCalls } from './server/spaces';
import type { SecurityAuthzHostCalls } from './server/security_authz';
import type { EncryptedSavedObjectsHostCalls } from './server/encrypted_saved_objects';
import type { ActionsCallbacks, ActionsHostCalls } from './server/actions_connector_types';
import type { AlertingCallbacks, AlertingHostCalls } from './server/alerting_rule_types';
import type { AlertingRulesHostCalls } from './server/alerting_rules';
import type { AgenticCallbacks, AgenticHostCalls } from './server/agentic_extensions';
import type { HttpOutboundHostCalls } from './server/http_outbound';
import type { InferenceHostCalls } from './server/inference';
import type { EventLogHostCalls } from './server/event_log';
import type { ShareLocatorsCallbacks, ShareLocatorsHostCalls } from './server/share_locators';
import type { DataViewsHostCalls } from './server/data_views';
import type { EmbeddableCallbacks } from './server/embeddable_definitions';
import type { ExpressionsCallbacks } from './server/expressions_functions';
import type { BrowserHttpHostCalls } from './browser/http';
import type { BrowserNotificationsHostCalls } from './browser/notifications';
import type { BrowserChromeHostCalls } from './browser/chrome';
import type { BrowserApplicationHostCalls, MountContext } from './browser/application';
import type { BrowserUiSettingsHostCalls } from './browser/ui_settings';
import type { BrowserAnalyticsHostCalls } from './browser/analytics';
import type {
  BrowserIdentityHostCalls,
  BrowserLicensingHostCalls,
  BrowserSpacesHostCalls,
} from './browser/platform_state';
import type { BrowserOverlaysHostCalls } from './browser/overlays';
import type { BrowserLocatorsHostCalls } from './browser/share_locators';

/** All boundary interfaces. Adding a module means adding its interfaces here. */
export interface CheckedInterfaces {
  logging: InterfaceUnknownAsJson<LoggingHostCalls>;
  httpRoutes: InterfaceUnknownAsJson<HttpRoutesCallbacks>;
  elasticsearch: InterfaceUnknownAsJson<ElasticsearchHostCalls>;
  licensing: LicensingHostCalls;
  identity: IdentityHostCalls;
  savedObjectsTypes: SavedObjectsTypesHostCalls;
  savedObjectsClient: SavedObjectsClientHostCalls;
  tasks: TasksHostCalls;
  tasksCallbacks: TasksCallbacks;
  telemetry: TelemetryHostCalls;
  telemetryCallbacks: TelemetryCallbacks;
  featureFlags: FeatureFlagsHostCalls;
  uiSettings: UiSettingsHostCalls;
  features: FeaturesHostCalls;
  capabilities: CapabilitiesHostCalls;
  capabilitiesCallbacks: CapabilitiesCallbacks;
  spaces: SpacesHostCalls;
  securityAuthz: SecurityAuthzHostCalls;
  encryptedSavedObjects: EncryptedSavedObjectsHostCalls;
  actions: ActionsHostCalls;
  actionsCallbacks: ActionsCallbacks;
  alerting: AlertingHostCalls;
  alertingCallbacks: AlertingCallbacks;
  alertingRules: AlertingRulesHostCalls;
  agentic: AgenticHostCalls;
  agenticCallbacks: AgenticCallbacks;
  httpOutbound: HttpOutboundHostCalls;
  inference: InferenceHostCalls;
  eventLog: EventLogHostCalls;
  shareLocators: ShareLocatorsHostCalls;
  shareLocatorsCallbacks: ShareLocatorsCallbacks;
  dataViews: DataViewsHostCalls;
  embeddableCallbacks: EmbeddableCallbacks;
  expressionsCallbacks: ExpressionsCallbacks;
  browserHttp: BrowserHttpHostCalls;
  browserNotifications: BrowserNotificationsHostCalls;
  browserChrome: BrowserChromeHostCalls;
  browserApplication: BrowserApplicationHostCalls;
  browserUiSettings: BrowserUiSettingsHostCalls;
  browserAnalytics: BrowserAnalyticsHostCalls;
  browserLicensing: BrowserLicensingHostCalls;
  browserSpaces: BrowserSpacesHostCalls;
  browserIdentity: BrowserIdentityHostCalls;
  browserOverlays: BrowserOverlaysHostCalls;
  browserLocators: BrowserLocatorsHostCalls;
}

/** `true` for every checked interface. A failing entry names itself in the compiler error. */
export type CatalogSerializability = {
  [K in keyof CheckedInterfaces]: IsSerializableInterface<CheckedInterfaces[K]>;
};

type AllTrue<T> = T[keyof T] extends true ? true : false;

/** The assertion. Fails to compile if any boundary interface breaks the rule. */
export type CatalogIsSerializable = Assert<AllTrue<CatalogSerializability>>;

/** The mount context is delivered as data, so it is checked too. */
export type MountContextIsSerializable = Assert<IsJsonSerializable<MountContext>>;

// ---------------------------------------------------------------------------
// Negative cases: the check must reject these. `@ts-expect-error` fails the build if it does not.
// ---------------------------------------------------------------------------

interface WithFunctionParam {
  run(params: { onDone: () => void }): Promise<void>;
}
interface WithDateResult {
  get(params: { id: string }): Promise<{ at: Date }>;
}
interface WithUnknownParam {
  put(params: { body: unknown }): Promise<void>;
}
interface WithClassResult {
  get(params: Record<string, never>): Promise<Map<string, JsonValue>>;
}
interface WithSyncMember {
  get(params: { id: string }): { id: string };
}

// @ts-expect-error a function inside params is not serializable
export type RejectsFunction = Assert<IsSerializableInterface<WithFunctionParam>>;
// @ts-expect-error a Date has methods
export type RejectsDate = Assert<IsSerializableInterface<WithDateResult>>;
// @ts-expect-error unknown is not known to be JSON
export type RejectsUnknown = Assert<IsSerializableInterface<WithUnknownParam>>;
// @ts-expect-error a Map is a class instance
export type RejectsClass = Assert<IsSerializableInterface<WithClassResult>>;
// @ts-expect-error every boundary member returns a promise
export type RejectsSync = Assert<IsSerializableInterface<WithSyncMember>>;
