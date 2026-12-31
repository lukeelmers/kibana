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
 * a boundary signature in the catalog breaks the rule for its side.
 *
 * Server (cross-process). Every host call and callback takes exactly 1 JSON argument and returns
 * a promise of JSON or void (`IsSerializableInterface`). JSON rejects functions, class instances
 * with methods (Date, Map, Promise, Observable), symbols and symbol keys, bigints, `unknown`, `any`,
 * `{}` and `object`. Overloads and optional later parameters are rejected.
 *
 * Browser (same page). Members may be synchronous and take positional JSON arguments, as the
 * implemented browser SDK does (`IsSameRealmInterface`). Data members must be JSON. Browser `*Live`
 * interfaces (DOM elements, history, React nodes, subscription callbacks) are the declared
 * exceptions (see `browser/live.ts`) and are not listed.
 *
 * Manifest contribution types are data and are checked with `IsJsonSerializable`.
 *
 * The implemented server modules use `unknown` for open payloads, so they are checked through
 * `InterfaceUnknownAsJson`, which still rejects functions and class instances.
 */

import type {
  Assert,
  InterfaceUnknownAsJson,
  IsJsonSerializable,
  IsSameRealmInterface,
  IsSerializableInterface,
  JsonValue,
  UnknownAsJson,
} from './types';
import type { LiveElement } from './browser/live';

import type {
  ElasticsearchHostCalls,
  HttpRoutesCallbacks,
  HttpRoutesContributions,
  IdentityHostCalls,
  LicensingContributions,
  LicensingHostCalls,
  LoggingHostCalls,
} from './server/implemented';
import type {
  SavedObjectsClientHostCalls,
  SavedObjectsTypesContributions,
  SavedObjectsTypesHostCalls,
} from './server/saved_objects';
import type { TasksCallbacks, TasksContributions, TasksHostCalls } from './server/tasks';
import type {
  TelemetryCallbacks,
  TelemetryContributions,
  TelemetryHostCalls,
} from './server/telemetry';
import type { FeatureFlagsContributions, FeatureFlagsHostCalls } from './server/feature_flags';
import type {
  ContractCallbacks,
  ContractContributions,
  ContractHostCalls,
} from './server/contract';
import type { UiSettingsContributions, UiSettingsHostCalls } from './server/ui_settings';
import type { FeaturesContributions, FeaturesHostCalls } from './server/features_privileges';
import type {
  CapabilitiesCallbacks,
  CapabilitiesContributions,
  CapabilitiesHostCalls,
} from './server/capabilities';
import type { SpacesHostCalls } from './server/spaces';
import type { SecurityAuthzHostCalls } from './server/security_authz';
import type {
  EncryptedSavedObjectsContributions,
  EncryptedSavedObjectsHostCalls,
} from './server/encrypted_saved_objects';
import type {
  ActionsCallbacks,
  ActionsContributions,
  ActionsHostCalls,
} from './server/actions_connector_types';
import type {
  AlertingCallbacks,
  AlertingContributions,
  AlertingHostCalls,
} from './server/alerting_rule_types';
import type { AlertingRulesHostCalls } from './server/alerting_rules';
import type {
  AgenticCallbacks,
  AgenticContributions,
  AgenticHostCalls,
} from './server/agentic_extensions';
import type { HttpOutboundHostCalls } from './server/http_outbound';
import type { InferenceContributions, InferenceHostCalls } from './server/inference';
import type { EventLogContributions, EventLogHostCalls } from './server/event_log';
import type {
  ShareLocatorsCallbacks,
  ShareLocatorsContributions,
  ShareLocatorsHostCalls,
} from './server/share_locators';
import type { DataViewsHostCalls } from './server/data_views';
import type { EmbeddableCallbacks, EmbeddableContributions } from './server/embeddable_definitions';
import type {
  ExpressionsCallbacks,
  ExpressionsContributions,
} from './server/expressions_functions';
import type { BrowserHttpHostCalls } from './browser/http';
import type { BrowserNotificationsHostCalls } from './browser/notifications';
import type { BrowserChromeHostCalls } from './browser/chrome';
import type {
  ApplicationContributions,
  BrowserApplicationHostCalls,
  BrowserCapabilitiesHostCalls,
} from './browser/application';
import type {
  BrowserUiSettingsContributions,
  BrowserUiSettingsHostCalls,
} from './browser/ui_settings';
import type { BrowserI18nHostCalls, BrowserThemeHostCalls } from './browser/rendering';
import type { BrowserAnalyticsContributions, BrowserAnalyticsHostCalls } from './browser/analytics';
import type {
  BrowserFeatureFlagsHostCalls,
  BrowserIdentityHostCalls,
  BrowserLicensingHostCalls,
  BrowserSpacesHostCalls,
} from './browser/platform_state';
import type { BrowserOverlaysHostCalls } from './browser/overlays';
import type {
  BrowserLocatorsContributions,
  BrowserLocatorsHostCalls,
} from './browser/share_locators';
import type { BrowserRegistriesContributions } from './browser/registries';

/** Server boundary interfaces. Adding a module means adding its interfaces here. */
export interface CheckedServerInterfaces {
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
  contract: ContractHostCalls;
  contractCallbacks: ContractCallbacks;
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
}

/** Browser boundary interfaces, checked with the same-page rule. */
export interface CheckedBrowserInterfaces {
  browserHttp: BrowserHttpHostCalls;
  browserNotifications: BrowserNotificationsHostCalls;
  browserChrome: BrowserChromeHostCalls;
  browserApplication: BrowserApplicationHostCalls;
  browserCapabilities: BrowserCapabilitiesHostCalls;
  browserUiSettings: BrowserUiSettingsHostCalls;
  browserTheme: BrowserThemeHostCalls;
  browserI18n: BrowserI18nHostCalls;
  browserAnalytics: BrowserAnalyticsHostCalls;
  browserLicensing: BrowserLicensingHostCalls;
  browserFeatureFlags: BrowserFeatureFlagsHostCalls;
  browserSpaces: BrowserSpacesHostCalls;
  browserIdentity: BrowserIdentityHostCalls;
  browserOverlays: BrowserOverlaysHostCalls;
  browserLocators: BrowserLocatorsHostCalls;
}

/** Manifest contribution types of every module that has them. */
export interface CheckedContributions {
  httpRoutes: UnknownAsJson<HttpRoutesContributions>;
  licensing: LicensingContributions;
  savedObjectsTypes: SavedObjectsTypesContributions;
  tasks: TasksContributions;
  telemetry: TelemetryContributions;
  featureFlags: FeatureFlagsContributions;
  contract: ContractContributions;
  uiSettings: UiSettingsContributions;
  features: FeaturesContributions;
  capabilities: CapabilitiesContributions;
  encryptedSavedObjects: EncryptedSavedObjectsContributions;
  actions: ActionsContributions;
  alerting: AlertingContributions;
  agentic: AgenticContributions;
  inference: InferenceContributions;
  eventLog: EventLogContributions;
  shareLocators: ShareLocatorsContributions;
  embeddable: EmbeddableContributions;
  expressions: ExpressionsContributions;
  browserApplication: ApplicationContributions;
  browserUiSettings: BrowserUiSettingsContributions;
  browserAnalytics: BrowserAnalyticsContributions;
  browserLocators: BrowserLocatorsContributions;
  browserRegistries: BrowserRegistriesContributions;
}

/** `true` for every checked interface. A failing entry names itself in the compiler error. */
export type ServerSerializability = {
  [K in keyof CheckedServerInterfaces]: IsSerializableInterface<CheckedServerInterfaces[K]>;
};
export type BrowserSameRealm = {
  [K in keyof CheckedBrowserInterfaces]: IsSameRealmInterface<CheckedBrowserInterfaces[K]>;
};
export type ContributionsAreData = {
  [K in keyof CheckedContributions]: IsJsonSerializable<CheckedContributions[K]>;
};

type AllTrue<T> = T[keyof T] extends true ? true : false;

/** The assertions. Each fails to compile if any listed interface breaks its rule. */
export type ServerIsSerializable = Assert<AllTrue<ServerSerializability>>;
export type BrowserIsSameRealm = Assert<AllTrue<BrowserSameRealm>>;
export type ContributionsAreSerializable = Assert<AllTrue<ContributionsAreData>>;

// ---------------------------------------------------------------------------
// Negative cases: the check must reject these. `@ts-expect-error` fails the build if it does not.
// The later ones are the probes from the independent review (`sneak.ts`, `sneak2.ts`).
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
interface WithAnyResult {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  get(params: { id: string }): Promise<any>;
}
interface WithAnyParam {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  put(params: any): Promise<void>;
}
interface WithObjectParam {
  put(params: { body: object }): Promise<void>;
}
interface WithEmptyObjectResult {
  // eslint-disable-next-line @typescript-eslint/ban-types
  get(params: { id: string }): Promise<{}>;
}
interface WithOptionalSecondParam {
  get(params: { id: string }, options?: { refresh: boolean }): Promise<void>;
}
interface WithOverload {
  get(params: { id: string }): Promise<{ id: string }>;
  get(params: { ids: string[] }): Promise<{ ids: string[] }>;
}
interface WithSymbolKey {
  [Symbol.iterator]: (params: { id: string }) => Promise<void>;
}
interface WithLiveInParams {
  mount(params: { element: LiveElement }): Promise<void>;
}
interface WithZeroArgs {
  get(): Promise<{ id: string }>;
}
interface BrowserWithFunctionArg {
  subscribe(callback: (value: string) => void): () => void;
}
interface BrowserWithFunctionDataMember {
  helper: { run: () => void };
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
// @ts-expect-error Promise<any> hides any shape
export type RejectsAnyResult = Assert<IsSerializableInterface<WithAnyResult>>;
// @ts-expect-error any as the parameter hides any shape
export type RejectsAnyParam = Assert<IsSerializableInterface<WithAnyParam>>;
// @ts-expect-error object accepts functions and class instances
export type RejectsObject = Assert<IsSerializableInterface<WithObjectParam>>;
// @ts-expect-error {} accepts anything but null and undefined
export type RejectsEmptyObject = Assert<IsSerializableInterface<WithEmptyObjectResult>>;
// @ts-expect-error a boundary member takes exactly 1 argument
export type RejectsSecondParam = Assert<IsSerializableInterface<WithOptionalSecondParam>>;
// @ts-expect-error overloads have no single wire shape
export type RejectsOverload = Assert<IsSerializableInterface<WithOverload>>;
// @ts-expect-error symbol keys do not survive JSON
export type RejectsSymbolKey = Assert<IsSerializableInterface<WithSymbolKey>>;
// @ts-expect-error a Live brand is a live object
export type RejectsLive = Assert<IsSerializableInterface<WithLiveInParams>>;
// @ts-expect-error a boundary member takes exactly 1 argument
export type RejectsZeroArgs = Assert<IsSerializableInterface<WithZeroArgs>>;
// @ts-expect-error a callback argument belongs in a Live interface
export type BrowserRejectsFunctionArg = Assert<IsSameRealmInterface<BrowserWithFunctionArg>>;
type FunctionDataCheck = IsSameRealmInterface<BrowserWithFunctionDataMember>;
// @ts-expect-error a data member must be JSON
export type BrowserRejectsFunctionData = Assert<FunctionDataCheck>;
// @ts-expect-error a Live brand is a live object on the browser side too
export type BrowserRejectsLive = Assert<IsSameRealmInterface<WithLiveInParams>>;
