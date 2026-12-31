/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { LicenseType } from '../../src/modules/licensing';
import type {
  DurationString,
  EpochMillis,
  IsoDateString,
  JsonObject,
  JsonSchemaObject,
} from '../types';
import { defineModule } from '../types';

/**
 * alerting.ruleTypes@1
 *
 * A plugin declares rule types as data and supplies 1 callback per type, `executeRule`. Alerting
 * and Task Manager stay in Kibana: scheduling, API keys, rule saved objects, alerts-as-data
 * indices, flapping, maintenance windows, notification throttling, action scheduling, the event
 * log, rule monitoring and gap detection are unchanged. The plugin computes which alerts are
 * active and what their data is.
 *
 * Execution contract, in the order Kibana runs it. Paths are under
 * `x-pack/platform/plugins/shared/alerting/server/`.
 *
 * 1. Task Manager claims the rule task. Alerting loads the rule, checks the license and that the
 *    rule type is enabled, builds the fake request from the rule's API key, and loads the tracked
 *    alerts (active and recovered) of the previous run, the maintenance windows and the flapping
 *    settings. Nothing changes up to here.
 * 2. Kibana opens a request scope whose principal is the API key owner, so host calls with
 *    `as: currentUser` run with the rule's API key exactly as `services.scopedClusterClient`
 *    does today. The scope deadline is the task start plus the effective timeout, minus a reserve
 *    for the commit. The effective timeout is resolved as today (`lib/get_rule_task_timeout.ts`):
 *    `xpack.alerting.rules.run.ruleTypeOverrides`, then `rules.run.timeout`, then the type's
 *    `ruleTaskTimeout`, then 5m.
 * 3. Kibana calls `alerting_ruleTypes_v1_executeRule` with `RuleExecuteInput`: params, the
 *    previous rule state, timing, and a snapshot of the tracked alerts.
 * 4. The plugin's executor runs. The runtime gives it a local alerts client with today's
 *    synchronous shape (`report`, `setAlertData`, `isTrackedAlert`, `getRecoveredAlerts`,
 *    `getAlertLimitValue`, `setAlertLimitReached`). It answers from the snapshot and buffers what
 *    the executor reports. `report()` must stay synchronous because 18 executor files read `uuid`,
 *    `start` or `alertDoc` from its return value (alert details URLs in context). Tracked active
 *    alerts keep their uuid and start. A new alert gets a v4 uuid from the runtime and
 *    `start` = `startedAt`.
 *
 *    Framework change (S, about 30 lines, ResponseOps). Today the framework assigns the uuid of a
 *    new alert (`new Alert(id)`), and an alert that recovered and fires again gets a new uuid
 *    (`alerts_client/legacy_alerts_client.ts:113-121`). The alerts client must accept an optional
 *    caller-supplied uuid on create and report, and the host must reject a uuid that does not
 *    match a tracked active alert. Without this change the runtime cannot return a correct uuid
 *    synchronously.
 * 5. The runtime sends buffered alerts with `reportAlerts` host calls: when the buffer reaches
 *    1,000 alerts and once more before the executor returns. The host validates each alert
 *    against the declared action groups and the alerts-as-data mapping, applies the alert limit,
 *    and stages the batch for this execution. It writes nothing yet. `report()` throws once the
 *    limit is reached, as today. If the executor lets that error escape, the run is recorded as a
 *    success but the rule state is not carried forward (`task_runner/rule_type_runner.ts:354-389`).
 * 6. The plugin returns `RuleExecuteResult`: the new rule state and the last run outcome. Kibana
 *    commits the staged alerts (alerts-as-data writes, flapping, recovery, action scheduling)
 *    exactly as the in-process alerts client does at the end of a run, persists the state in the
 *    task, and writes the event log.
 *
 * Timeouts and cancellation. Today a timeout does not kill the executor. Cancel aborts in-flight
 * searches and flips `shouldStopExecution()` (`task_runner/task_runner.ts:1136-1162`). When
 * `cancelAlertsOnRuleTimeout` is true (the default) the framework skips persisting alerts of the
 * cancelled run (`task_runner/rule_type_runner.ts:409-421`). Task Manager drops the returned state
 * on timeout in both modes (`task_manager/server/task_running/task_runner.ts:972-993`). The SDK
 * does the same at the deadline: the runtime flips `shouldStopExecution()`, aborts the executor's
 * `AbortSignal`, and Kibana closes the scope so in-flight host calls end with `scope_closed`.
 * Staged alerts of the run are discarded.
 *
 * `cancelAlertsOnRuleTimeout: false` is refused in 1.0. Only the 8 security detection rule types
 * set it (`security_solution/server/lib/detection_engine/rule_types/create_security_rule_type_wrapper.ts:140`)
 * and they are out of scope (below). Supporting it needs no framework change. The adapter would
 * keep the scope open past the deadline and commit when the executor returns (S to M, ResponseOps).
 *
 * Errors. A thrown error (error envelope) records the run as failed with the envelope message.
 * `details.errorSource` (`user` or `framework`) is copied to the task error source. An unreachable
 * plugin process records `framework` and leaves the state untouched, so the next run starts from
 * the last good state.
 *
 * State. `state` is plain JSON in and out, as it is today (it is stored in the task document).
 * The host refuses a state larger than 1 MiB with `bad_request` and records the run as failed.
 * That cap is new. Today there is no limit beyond the task document size.
 *
 * Backfill. Ad hoc runs (`ad_hoc_run` tasks for gap fills) call the same executor with an overridden
 * `startedAt`. They use the same callback with `startedAtOverridden: true`.
 *
 * Rule types out of scope for 1.0: the 8 `siem.*` detection types, `siem.notifications` and
 * attack discovery (10 types). They depend on the security solution's in-process services and
 * the `false` timeout mode. `.es-query` and `custom_threshold` need plugin-side porting first
 * because they build search sources. About 34 other rule types fit once the uuid change lands.
 */

// ---------------------------------------------------------------------------
// Manifest registration (data)
// ---------------------------------------------------------------------------

export interface ActionGroupDeclaration {
  id: string;
  name: string;
  severity?: { level: number };
}

export interface ActionVariableDeclaration {
  name: string;
  description: string;
  usesPublicBaseUrl?: boolean;
}

/**
 * Alerts-as-data resources for the rule type (`IRuleTypeAlerts` today). `fieldMap` is the same
 * plain object rule types pass to `mappingFromFieldMap` today.
 */
export interface RuleTypeAlertsDeclaration {
  context: string;
  fieldMap: JsonObject;
  shouldWrite?: boolean;
  useEcs?: boolean;
  useLegacyAlerts?: boolean;
  isSpaceAware?: boolean;
  secondaryAlias?: string;
  /** Send the current alert document of every tracked alert in `trackedAlerts`. Off by default. */
  includeTrackedAlertDocs?: boolean;
}

/**
 * Saved object references inside rule params, as data. Replaces `useSavedObjectReferences`
 * (`extractReferences` and `injectReferences` functions) for the common case of ids at known
 * places in params. Kibana extracts on write and injects on read.
 */
export interface RuleParamsReference {
  /** JSON Pointer into params, e.g. `/indexId`. A trailing `/-` means every item of an array. */
  pointer: string;
  /** Saved object type, e.g. `index-pattern`. */
  type: string;
  /** Reference name prefix. Defaults to the pointer with `/` replaced by `_`. */
  name?: string;
}

export interface RuleTypeDeclaration {
  /** Rule type id, e.g. `transform_health`. Unique across Kibana. */
  id: string;
  name: string;
  category: string;
  producer: string;
  solution: 'stack' | 'observability' | 'security';
  minimumLicenseRequired: LicenseType;
  /** JSON Schema for params. Kibana validates params on create, update and before each run. */
  paramsSchema: JsonSchemaObject;
  actionGroups: ActionGroupDeclaration[];
  defaultActionGroupId: string;
  recoveryActionGroup?: ActionGroupDeclaration;
  actionVariables?: {
    context?: ActionVariableDeclaration[];
    state?: ActionVariableDeclaration[];
    params?: ActionVariableDeclaration[];
  };
  isExportable: boolean;
  defaultScheduleInterval?: DurationString;
  ruleTaskTimeout?: DurationString;
  cancelAlertsOnRuleTimeout?: boolean;
  doesSetRecoveryContext?: boolean;
  autoRecoverAlerts?: boolean;
  alerts?: RuleTypeAlertsDeclaration;
  paramsReferences?: RuleParamsReference[];
  /**
   * Relative URL template for "view in app", e.g. `/app/transform#/?_a=(id:'{params.transformId}')`.
   * Placeholders are `{params.<path>}` and `{rule.id}`. Replaces `getViewInAppRelativeUrl`.
   */
  viewInAppUrlTemplate?: string;
  priority?: 'standard' | 'deferrable';
  internallyManaged?: boolean;
}

export interface AlertingContributions {
  /** Owned by `alerting.ruleTypes`. Extension point `alerting.RuleType`. */
  ruleTypes: RuleTypeDeclaration[];
}

// ---------------------------------------------------------------------------
// Callbacks (host calls plugin)
// ---------------------------------------------------------------------------

/** The rule as `SanitizedRuleConfig` today, without the API key. */
export interface RuleSnapshot {
  id: string;
  name: string;
  tags: string[];
  consumer: string;
  producer: string;
  revision: number;
  enabled: boolean;
  schedule: { interval: DurationString };
  ruleTypeId: string;
  ruleTypeName: string;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: IsoDateString;
  updatedAt: IsoDateString;
  throttle: string | null;
  notifyWhen: string | null;
  muteAll: boolean;
  snoozeSchedule?: JsonObject[];
  alertDelay?: { active: number };
}

/** One alert the previous run left active or recovered, from the alerting task state. */
export interface TrackedAlert {
  /** Alert instance id chosen by the executor, e.g. a host name. */
  id: string;
  uuid: string;
  /** `active` or `recovered`, from the task state (`trackedAlerts.active` / `.recovered`). */
  status: 'active' | 'recovered';
  start?: IsoDateString;
  actionGroup?: string;
  /** Alert instance state the executor stored. */
  state: JsonObject;
  flapping: boolean;
  /** The alert document, when the declaration sets `alerts.includeTrackedAlertDocs`. */
  alertDoc?: JsonObject;
}

export interface RuleExecuteInput {
  ruleTypeId: string;
  /** Uuid of this run. The key for `reportAlerts` and `findAlerts`. */
  executionId: string;
  rule: RuleSnapshot;
  /** Validated params with references injected. */
  params: JsonObject;
  /** State the previous run returned, `{}` on the first run. */
  state: JsonObject;
  startedAt: EpochMillis;
  startedAtOverridden: boolean;
  previousStartedAt: EpochMillis | null;
  spaceId: string;
  namespace?: string;
  flappingSettings: { enabled: boolean; lookBackWindow: number; statusChangeThreshold: number };
  maintenanceWindows: Array<{ id: string; name: string }>;
  trackedAlerts: { active: TrackedAlert[]; recovered: TrackedAlert[] };
  /** Maximum alerts this run may report (`getAlertLimitValue`). */
  alertLimit: number;
  /** `queryDelay` in executor options today, from the rules settings. */
  queryDelaySec?: number;
  isServerless: boolean;
  /** `server.publicBaseUrl`, for absolute links in alert context. */
  publicBaseUrl?: string;
}

export interface RuleLastRun {
  /** `addLastRunWarning` today. */
  warnings?: string[];
  /** `setLastRunOutcomeMessage` today. */
  outcomeMessage?: string;
  /** `addLastRunError` today. */
  errors?: string[];
}

export interface RuleExecuteResult {
  /** New rule state, persisted for the next run. */
  state: JsonObject;
  lastRun?: RuleLastRun;
}

export interface AlertingCallbacks {
  /**
   * Runs 1 rule execution in the rule's API key scope.
   *
   * Replaces the `executor` of a type registered with `plugin.alerting.setup.registerType`
   * (12 plugins). The executor services map as follows: `scopedClusterClient` to
   * `elasticsearch@1`, `savedObjectsClient` to `savedObjects.client@1`, `uiSettingsClient` to
   * `uiSettings@1`, `alertsClient` to the local client plus `reportAlerts`, `ruleResultService`
   * to `RuleExecuteResult.lastRun`, `getMaintenanceWindowIds` and `getTimeRange` to input data,
   * `shouldStopExecution` to the scope deadline and abort, `getDataViews` to `dataViews@1`.
   */
  executeRule(input: RuleExecuteInput): Promise<RuleExecuteResult>;
}

// ---------------------------------------------------------------------------
// Host calls (plugin calls host), only valid inside an executeRule scope
// ---------------------------------------------------------------------------

/** `report()` today. `uuid` and `start` come from the local client (tracked or new). */
export interface ReportedAlertWire {
  id: string;
  uuid: string;
  start: IsoDateString;
  actionGroup: string;
  state?: JsonObject;
  context?: JsonObject;
  /** Alerts-as-data fields, validated against the declared field map. */
  payload?: JsonObject;
}

/** `setAlertData()` today, for an active alert reported in this run or a recovered alert. */
export interface AlertDataUpdateWire {
  id: string;
  context?: JsonObject;
  payload?: JsonObject;
}

export interface ReportAlertsParams {
  executionId: string;
  reported: ReportedAlertWire[];
  updates: AlertDataUpdateWire[];
  /** `setAlertLimitReached(true)` today. */
  limitReached?: boolean;
}

export interface ReportAlertsResult {
  /** Alerts staged so far in this run. */
  staged: number;
  /** `true` once the run reached the alert limit; further reported alerts are dropped. */
  limitReached: boolean;
  /** Per alert problems (unknown action group, payload not in the field map). */
  rejected: Array<{ id: string; reason: string }>;
}

export interface FindAlertsParams {
  executionId: string;
  /** Elasticsearch query DSL, restricted to this rule's alerts by the host. */
  query?: JsonObject;
  size?: number;
  sort?: JsonObject[];
  aggs?: JsonObject;
}

export interface FindAlertsResult {
  hits: JsonObject[];
  total: number;
  aggregations?: JsonObject;
}

export interface AlertingHostCalls {
  /**
   * Stages reported alerts and alert data for the current run. The runtime's local alerts client
   * calls this; plugin code calls `report()` and `setAlertData()` as today.
   *
   * Replaces `type.RuleExecutorAlertsClient.report` (14 plugins),
   * `type.RuleExecutorAlertsClient.setAlertData` (13 plugins) and
   * `type.RuleExecutorAlertsClient.setAlertLimitReached` (5 plugins).
   */
  reportAlerts(params: ReportAlertsParams): Promise<ReportAlertsResult>;
  /**
   * Proposed. Searches this rule's alerts-as-data documents. New: the executor alerts client has no
   * search today. The audit rows `type.RuleExecutorAlertsClient.find`, `.get` and
   * `.getAuthorizedAlertsIndices` are the rule registry's user-scoped alerts client in route
   * handlers (e.g. `rule_registry/server/routes/find.ts:66`), an extractor name collision. They are
   * not executor usages, so this module does not claim them.
   */
  findAlerts(params: FindAlertsParams): Promise<FindAlertsResult>;
}

export const ALERTING_RULE_TYPES_MODULE = defineModule<
  AlertingHostCalls,
  AlertingCallbacks,
  AlertingContributions
>({
  name: 'alerting.ruleTypes',
  side: 'server',
  version: '1.0',
  status: 'specified',
  kinds: ['manifest', 'callbacks', 'host_calls', 'local_lib'],
  owner: '@elastic/response-ops',
  description:
    'Declare rule types as data with an executeRule callback; stage alerts-as-data for the run.',
  contributions: {
    ruleTypes: {
      summary: 'Rule type declarations with params schema, action groups and alerts resources.',
      replaces: [{ api: 'plugin.alerting.setup.registerType', plugins: 12 }],
      since: '1.0',
      extensionPoint: 'alerting.RuleType',
    },
  },
  callbacks: {
    executeRule: {
      summary: 'Run 1 rule execution.',
      replaces: [{ api: 'plugin.alerting.setup.registerType', plugins: 12 }],
      since: '1.0',
      scope: 'request',
    },
  },
  hostCalls: {
    reportAlerts: {
      summary: 'Stage reported alerts and alert data for the run.',
      replaces: [
        { api: 'type.RuleExecutorAlertsClient.report', plugins: 14 },
        { api: 'type.RuleExecutorAlertsClient.setAlertData', plugins: 13 },
        { api: 'type.RuleExecutorAlertsClient.setAlertLimitReached', plugins: 5 },
      ],
      since: '1.0',
      scope: 'request',
    },
    findAlerts: {
      summary: "Search this rule's alerts.",
      replaces: [],
      since: '1.0',
      scope: 'request',
    },
  },
  permissions: [],
  coveredWithoutOperation: [
    {
      api: 'type.RuleExecutorAlertsClient.getRecoveredAlerts',
      plugins: 10,
      how: 'Local: tracked active alerts from the input that the run did not report. Valid after the executor finishes reporting, as today.',
    },
    {
      api: 'type.RuleExecutorAlertsClient.getAlertLimitValue',
      plugins: 5,
      how: 'Input field alertLimit.',
    },
    {
      api: 'type.RuleExecutorAlertsClient.isTrackedAlert',
      plugins: 2,
      how: 'Local: lookup in the trackedAlerts snapshot.',
    },
    {
      api: 'type.RuleResultService.addLastRunWarning',
      plugins: 2,
      how: 'Result field lastRun.warnings.',
    },
    {
      api: 'type.RuleResultService.setLastRunOutcomeMessage',
      plugins: 2,
      how: 'Result field lastRun.outcomeMessage.',
    },
  ],
  omitted: [
    {
      api: 'plugin.alerting.setup.registerConnectorAdapter',
      plugins: 3,
      reason: 'System action adapters run inside alerting with Kibana privileges.',
    },
    {
      api: 'plugin.alerting.setup.frameworkAlerts',
      plugins: 3,
      reason: 'A flag read by rule registry consumers; becomes host info in config@1 when needed.',
    },
    {
      api: 'plugin.alerting.setup.getConfig',
      plugins: 3,
      reason: 'Alerting config values; same as frameworkAlerts.',
    },
  ],
  notes: [
    'The deprecated alertFactory is not offered. Rule types still on it port to the alerts client first; that is an in-process change ResponseOps already tracks.',
    'getSearchSourceClient and share are not offered in executor services. Rule types that build search sources (es query rule) keep the query building in the plugin and send DSL or ES|QL through elasticsearch@1.',
    'getAsyncSearchClient maps to async search endpoints through elasticsearch@1; the polling loop is a library in the runtime.',
    'Rule types with useSavedObjectReferences functions that do more than move ids port to paramsReferences or stay in Kibana.',
  ],
});
