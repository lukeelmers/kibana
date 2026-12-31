/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { LicenseType } from '../../src/modules/licensing';
import type { EpochMillis, JsonObject, JsonSchemaObject, JsonValue } from '../types';
import { defineModule } from '../types';

/**
 * actions.connectorTypes@1
 *
 * A plugin declares connector types as data and supplies 1 callback per type, `execute`. The
 * actions plugin and Task Manager stay in Kibana: they own connector CRUD, secrets (encrypted
 * saved objects), authorization, queuing, retries, the event log and telemetry. The plugin owns
 * only what happens when a connector runs.
 *
 * Execution contract, in the order Kibana runs it:
 *
 * 1. Kibana decides to run a connector (`_execute` route, a rule action, a workflow step, Agent
 *    Builder). It checks the license (`minimumLicenseRequired`), that the type is enabled
 *    (`xpack.actions.enabledActionTypes`), and the caller's authorization, exactly as today.
 * 2. Kibana decrypts the connector's secrets, validates `config`, `secrets` and `params` against
 *    the JSON Schemas in the declaration, and checks every URL field the declaration lists against
 *    `xpack.actions.allowedHosts`. A validation failure never reaches the plugin.
 * 3. Kibana opens a scope and calls `actions_connectorTypes_v1_execute` with
 *    `ConnectorExecuteInput`. The scope is a request scope when the execution has a user (an
 *    `_execute` request, or a rule action run with the rule's API key, in which case the principal
 *    is the API key owner). It is a background scope otherwise (unsecured executions such as
 *    system notifications). The deadline is the task start plus the effective task timeout (5m by
 *    default, `actions/server/action_type_registry.ts:466-476`, `task_manager/server/task.ts:25`)
 *    minus a commit margin, and never later than the type's `timeout` or, for `_execute`, the route
 *    timeout. The margin matters: when a task outlives its timeout, Task Manager cancels it, marks
 *    it failed and does not retry it (`task_manager/server/task_running/task_runner.ts:815-826`,
 *    `:844-882`).
 * 4. The plugin calls out through `http.outbound@1` (or Elasticsearch through `elasticsearch@1`)
 *    with the scope token. Kibana applies proxy, TLS and allowlist policy and counts request body
 *    bytes for this execution (`actions/server/lib/axios_utils.ts:116-122`).
 * 5. The plugin returns `ConnectorExecuteResult`. Kibana adds `actionId`, writes the event log
 *    entry, and for queued executions maps `retry` onto Task Manager.
 *
 * Failure mapping, kept identical to today (`actions/server/lib/action_executor.ts:691-731`,
 * `actions/server/lib/task_runner_factory.ts:152-174`, `task_manager/server/lib/get_retry_at.ts:40-70`):
 * - A returned `status: 'error'` is forced to `errorSource: 'user'`, as today. Its `retry` decides:
 *   `false` stops, an epoch millis retries at that time, `true` or absent retries with Task
 *   Manager's backoff (30s, then 5m per failure) while attempts remain.
 * - A thrown error (any error envelope from the callback) retries unless the envelope says
 *   `details.retry: false`, as `isRetryableError(err) ?? true` does today. Its error source is
 *   `framework` unless `details.errorSource` says otherwise.
 * - An unreachable process (`unavailable`) retries, so a restarting plugin process does not lose
 *   queued notifications.
 * - A callback that passes its deadline fails with `timeout` and is not retried, which matches
 *   Task Manager's handling of an expired task today. The commit margin in step 3 keeps the host
 *   able to record the result.
 * - `_execute`, Workflows and Agent Builder run connectors synchronously, with no queue and no
 *   retry (`actions/server/application/connector/methods/execute/execute.ts:56-66`,
 *   `workflows_execution_engine/server/connector_executor.ts:125-144`). Only rule actions and
 *   `enqueueExecution` go through Task Manager.
 *
 * Delivery is at least once for queued executions. The idempotency key is `executionKey`: the id of
 * the queued execution's `action_task_params` saved object, which is created once per enqueued
 * action and stays the same across Task Manager retries of that action
 * (`actions/server/create_execute_function.ts:197-229`). It is unique per (rule run, action, alert
 * or summary), because each enqueued action gets its own params object. Today's `executionId` is
 * the rule run's uuid, shared by every action of the run, and `actionExecutionId` is new on every
 * attempt, so neither works. Kibana cannot supply `executionKey` today without a change: the
 * executor's `taskInfo` carries only `scheduled` and `attempts`
 * (`actions/server/lib/action_executor.ts:101-104`). The change is small (about 10 lines in the
 * actions plugin: add `actionTaskParamsId` to `taskInfo` in `task_runner_factory.ts:85-90`).
 * Synchronous executions get a fresh key per call and no retry semantics.
 *
 * Cancellation. Kibana aborts the callback HTTP request when the scope closes (deadline, Task
 * Manager cancel, the end user request aborted). The runtime turns that into an `AbortSignal`;
 * in-flight `http.outbound` calls of the scope are aborted by the host at the same moment.
 *
 * Secrets. Decrypted secrets cross the boundary in the callback body, because the plugin cannot run
 * the connector without them. The host sends a connector's secrets only to the plugin that declared
 * its type, only inside `execute`, `validate` and hook callbacks, and never logs bodies. That limits
 * the host's exposure; it does not control the plugin's. Once a secret is in the plugin's memory,
 * the plugin's own logging (which ships to Kibana through `logging@1`), APM body capture and any
 * log of a URL that embeds a secret (Teams `webhookUrl`) can leak it, and today several connectors
 * do log URLs or request bodies at debug (`actions/server/sub_action_framework/sub_action_connector.ts:112`,
 * `stack_connectors/server/connector_types/tines/tines.ts:123-225`). The trust model is therefore
 * "the plugin that declares a connector type is trusted with its secrets". `http.outbound@1.1`
 * proposes secret references resolved by the host, so most connectors never hold secrets at all.
 * `url` placement over plain http is refused off loopback (already a protocol 1 rule).
 */

// ---------------------------------------------------------------------------
// Manifest registration (data)
// ---------------------------------------------------------------------------

/**
 * Feature ids a connector type can be used from (`AlertingConnectorFeatureId` and friends), e.g.
 * `alerting`, `cases`, `uptime`, `siem`, `workflows`, `agentBuilder`.
 */
export type ConnectorFeatureId = string;

/**
 * A JSON Pointer into `config` or `secrets` whose value is a URL. Kibana checks each against
 * `xpack.actions.allowedHosts` on create, update and before every execution. This replaces the
 * most common `customValidator`: 11 stack connector types call `ensureUriAllowed` directly
 * (webhook, pagerduty, torq, swimlane, jira, slack_api, http, cases_webhook, xmatters, teams,
 * slack), 14 counting the 3 servicenow types through `lib/servicenow/validators.ts`, and 14
 * sub-action connectors validate URLs through `urlAllowListValidator`.
 */
export interface ConnectorUrlField {
  in: 'config' | 'secrets';
  pointer: string;
  /** Allow the field to be empty or absent. */
  optional?: boolean;
}

/** One sub-action of a sub-action connector (`registerSubActionConnectorType`). */
export interface SubActionDeclaration {
  name: string;
  /** JSON Schema for `subActionParams`. */
  paramsSchema: JsonSchemaObject;
}

/**
 * Parameter template rendering. When a rule action runs, Kibana renders mustache templates in
 * string params with the alert's variables. This declaration says how, so most types need no
 * `renderParameterTemplates` callback.
 */
export interface ConnectorParamsTemplating {
  /** JSON Pointers of params to render. Defaults to every string param. */
  pointers?: string[];
  /** Escaping applied to variables. Defaults to `none`. */
  escape?: 'none' | 'json' | 'markdown' | 'slack' | 'html';
  /** Call the `renderParams` callback instead of rendering in Kibana. */
  custom?: boolean;
}

export interface ConnectorTypeDeclaration {
  /** Connector type id, e.g. `.teams`. Unique across Kibana. */
  id: string;
  name: string;
  description?: string;
  minimumLicenseRequired: LicenseType;
  supportedFeatureIds: ConnectorFeatureId[];
  /** JSON Schema for `config` (non-secret, stored in clear). */
  configSchema: JsonSchemaObject;
  /** JSON Schema for `secrets` (stored encrypted). */
  secretsSchema: JsonSchemaObject;
  /** JSON Schema for `params`. For sub-action connectors, the `{ subAction, subActionParams }` envelope. */
  paramsSchema: JsonSchemaObject;
  urlFields?: ConnectorUrlField[];
  subActions?: SubActionDeclaration[];
  templating?: ConnectorParamsTemplating;
  /** Optional callbacks this type implements. Kibana calls only the ones listed. */
  callbacks?: Array<'validate' | 'renderParams' | 'preSave' | 'postSave' | 'postDelete'>;
  /**
   * Task Manager attempts for queued executions. As today, `xpack.actions.run.maxAttempts` and
   * `xpack.actions.run.connectorTypeOverrides` override this value (`actions/server/actions_config.ts:371-381`).
   */
  maxAttempts?: number;
  /** Upper bound for 1 execution, a duration string such as `60s`. Never later than the task deadline. */
  timeout?: string;
  isTestable?: boolean;
  isDeprecated?: boolean;
  isExperimental?: boolean;
}

export interface ActionsContributions {
  /** Owned by `actions.connectorTypes`. Extension point `actions.ConnectorType`. */
  connectorTypes: ConnectorTypeDeclaration[];
}

// ---------------------------------------------------------------------------
// Callbacks (host calls plugin)
// ---------------------------------------------------------------------------

/**
 * Where the execution came from, as `ActionExecutionSource` today without the live objects:
 * `request` is replaced by the scope, the saved object source by its type and id.
 */
export type ConnectorExecutionSource =
  | { type: 'HTTP_REQUEST' }
  | { type: 'SAVED_OBJECT'; savedObjectType: string; savedObjectId: string }
  | { type: 'NOTIFICATION'; connectorId?: string; requesterId: string }
  | { type: 'BACKGROUND_TASK'; taskType?: string };

export interface ConnectorExecuteInput {
  connectorTypeId: string;
  /** The connector (saved object or preconfigured) id. `actionId` in today's executor options. */
  connectorId: string;
  /**
   * Idempotency key: the `action_task_params` id of a queued execution, the same across its Task
   * Manager retries and unique per enqueued action. Needs the actions change described in the
   * module header. For synchronous executions, a fresh uuid per call.
   */
  executionKey: string;
  /** New on every attempt. Today's `actionExecutionId`; for logs and the event log only. */
  attemptId: string;
  /** The rule run uuid for rule actions (today's `executionId`), shared by every action of the run. */
  ruleExecutionId?: string;
  config: JsonObject;
  /** Decrypted secrets, validated against `secretsSchema`. */
  secrets: JsonObject;
  /** Rendered and validated params. */
  params: JsonObject;
  source?: ConnectorExecutionSource;
  /** Present for queued executions. `scheduled` and attempts as in `taskInfo` today. */
  task?: { scheduledAt: EpochMillis; attempts: number; maxAttempts: number };
  /** Space the connector runs in. */
  spaceId: string;
  /** User profile uid of the requester, when known. */
  profileUid?: string;
  connectorVersion?: string;
}

export type ConnectorErrorSource = 'user' | 'framework';

export interface ConnectorExecuteResult {
  status: 'ok' | 'error';
  /** Returned to callers of `_execute`, Workflows and Agent Builder. */
  data?: JsonValue;
  /** Message for the user, already translated using `scope.locale`. */
  message?: string;
  /** The third party's message, untranslated. */
  serviceMessage?: string;
  /**
   * For `status: 'error'`: `false` stops, an epoch millis retries at that time (today a `Date`),
   * `true` or absent retries with Task Manager's backoff while attempts remain. Same as today.
   */
  retry?: boolean | EpochMillis;
  /** Ignored for a returned `status: 'error'`, which Kibana records as `user`, as today. */
  errorSource?: ConnectorErrorSource;
  errorName?: string;
  errorMeta?: JsonObject;
}

export interface ConnectorValidateInput {
  connectorTypeId: string;
  kind: 'config' | 'secrets' | 'params' | 'connector';
  config?: JsonObject;
  secrets?: JsonObject;
  params?: JsonObject;
}

export interface ConnectorValidateResult {
  /** Empty when valid. Each message is shown to the user as is (translated with `scope.locale`). */
  errors: Array<{ pointer?: string; message: string }>;
}

export interface ConnectorRenderParamsInput {
  connectorTypeId: string;
  connectorId?: string;
  params: JsonObject;
  /** Alert variables (`context`, `state`, `rule`, `alert`, `date`, ...). */
  variables: JsonObject;
}

export interface ConnectorRenderParamsResult {
  params: JsonObject;
}

export interface ConnectorHookInput {
  connectorTypeId: string;
  connectorId: string;
  hook: 'preSave' | 'postSave' | 'postDelete';
  config: JsonObject;
  /** Absent for `postDelete`. */
  secrets?: JsonObject;
  isUpdate?: boolean;
  /** `postSave` only. */
  wasSuccessful?: boolean;
}

export interface ConnectorHookResult {
  /** `preSave` only: errors reject the save with a 400. */
  errors?: Array<{ message: string }>;
}

export interface ActionsCallbacks {
  /**
   * Runs 1 connector execution. Request scope when the execution has a user, background
   * otherwise.
   *
   * Replaces the `executor` of a type registered with `plugin.actions.setup.registerType`
   * (3 plugins) and the sub-action dispatch of `plugin.actions.setup.registerSubActionConnectorType`
   * (2 plugins). stack_connectors alone registers 33 types through these (18 `registerType`, 15
   * `registerSubActionConnectorType`, `stack_connectors/server/connector_types/index.ts:67-111`).
   */
  execute(input: ConnectorExecuteInput): Promise<ConnectorExecuteResult>;
  /**
   * Custom validation beyond JSON Schema and URL fields. Called only for types that list
   * `validate` in `callbacks`. Today `validateConfig`, `validateSecrets` and `validateParams` are
   * synchronous (`actions/server/lib/validate_with_schema.ts:17-120`), but every caller is already
   * async (create, update, execute), so the host awaits this callback there. Export calls
   * `validateSecrets` too (`actions/server/saved_objects/transform_connectors_for_export.ts:48`).
   *
   * Replaces `validate.*.customValidator` of types registered with
   * `plugin.actions.setup.registerType` (3 plugins).
   */
  validate(input: ConnectorValidateInput): Promise<ConnectorValidateResult>;
  /**
   * Custom mustache rendering of params for rule actions. Called only for types that set
   * `templating.custom`. Today `renderActionParameterTemplates` is synchronous in the actions start
   * contract and alerting calls it synchronously (`alerting/server/task_runner/transform_action_params.ts:128,207`);
   * 17 stack connector types implement it. A remote `renderParams` needs alerting to await it,
   * which is an alerting framework change (ResponseOps, small). Until then 1.0 offers only the
   * declarative `templating` above, and types with custom rendering stay in process.
   *
   * Replaces `renderParameterTemplates` of types registered with
   * `plugin.actions.setup.registerType` (3 plugins).
   */
  renderParams(input: ConnectorRenderParamsInput): Promise<ConnectorRenderParamsResult>;
  /**
   * Connector lifecycle hooks. Request scope (the user saving or deleting the connector).
   *
   * Replaces `preSaveHook`, `postSaveHook` and `postDeleteHook` of types registered with
   * `plugin.actions.setup.registerType` (3 plugins).
   */
  hook(input: ConnectorHookInput): Promise<ConnectorHookResult>;
}

// ---------------------------------------------------------------------------
// Host calls (plugin calls host): using connectors
// ---------------------------------------------------------------------------

export interface ConnectorSummary {
  id: string;
  connectorTypeId: string;
  name: string;
  isPreconfigured: boolean;
  isSystemAction: boolean;
  isDeprecated: boolean;
  isMissingSecrets?: boolean;
  /** Non-secret config. Absent for preconfigured connectors that do not expose config. */
  config?: JsonObject;
}

export interface ConnectorTypeSummary {
  id: string;
  name: string;
  enabled: boolean;
  enabledInConfig: boolean;
  enabledInLicense: boolean;
  minimumLicenseRequired: LicenseType;
  supportedFeatureIds: string[];
  isSystemActionType: boolean;
}

export interface ListConnectorsParams {
  /** Only connectors whose type supports this feature id. */
  featureId?: string;
  includeSystemActions?: boolean;
}

export interface GetConnectorParams {
  id: string;
}

export interface GetConnectorsParams {
  ids: string[];
}

export interface ExecuteConnectorParams {
  id: string;
  params: JsonObject;
  /** Defaults to the current user (request scope). `internalUser` needs `actions.unsecuredExecute`. */
  as?: 'currentUser' | 'internalUser';
  /** For `as: internalUser`: the saved object or notification that requested the execution. */
  source?: ConnectorExecutionSource;
}

export interface ListConnectorTypesParams {
  featureId?: string;
}

export interface ActionsHostCalls {
  /**
   * Connectors visible to the current user in the scope's space.
   *
   * Replaces `type.ActionsClient.getAll` (13 plugins) on the client from
   * `plugin.actions.start.getActionsClientWithRequest` (17 plugins).
   */
  listConnectors(params: ListConnectorsParams): Promise<{ connectors: ConnectorSummary[] }>;
  /**
   * One connector by id.
   *
   * Replaces `type.ActionsClient.get` (10 plugins).
   */
  getConnector(params: GetConnectorParams): Promise<{ connector: ConnectorSummary }>;
  /**
   * Several connectors by id.
   *
   * Replaces `type.ActionsClient.getBulk` (4 plugins).
   */
  getConnectors(params: GetConnectorsParams): Promise<{ connectors: ConnectorSummary[] }>;
  /**
   * Runs a connector now and waits for the result. With `as: internal` the call is unsecured, as
   * `getUnsecuredActionsClient().execute` is today, and needs the `actions.unsecuredExecute`
   * permission.
   *
   * Replaces `type.ActionsClient.execute` (9 plugins) and
   * `plugin.actions.start.getUnsecuredActionsClient` (4 plugins).
   */
  executeConnector(params: ExecuteConnectorParams): Promise<{ result: ConnectorExecuteResult }>;
  /**
   * Connector types and whether each is enabled by config and license.
   *
   * Replaces `type.ActionsClient.listTypes` (8 plugins).
   */
  listConnectorTypes(
    params: ListConnectorTypesParams
  ): Promise<{ connectorTypes: ConnectorTypeSummary[] }>;
}

export const ACTIONS_CONNECTOR_TYPES_MODULE = defineModule<
  ActionsHostCalls,
  ActionsCallbacks,
  ActionsContributions
>({
  name: 'actions.connectorTypes',
  side: 'server',
  version: '1.0',
  status: 'specified',
  kinds: ['manifest', 'callbacks', 'host_calls'],
  owner: '@elastic/response-ops',
  description:
    'Declare connector types as data with an execute callback; list, read and run connectors.',
  contributions: {
    connectorTypes: {
      summary: 'Connector type declarations with JSON Schemas for config, secrets and params.',
      replaces: [
        { api: 'plugin.actions.setup.registerType', plugins: 3 },
        { api: 'plugin.actions.setup.registerSubActionConnectorType', plugins: 2 },
      ],
      since: '1.0',
      extensionPoint: 'actions.ConnectorType',
    },
  },
  callbacks: {
    execute: {
      summary: 'Run 1 connector execution.',
      replaces: [
        { api: 'plugin.actions.setup.registerType', plugins: 3 },
        { api: 'plugin.actions.setup.registerSubActionConnectorType', plugins: 2 },
      ],
      since: '1.0',
      scope: 'any',
    },
    validate: {
      summary: 'Custom validation of config, secrets or params.',
      replaces: [{ api: 'plugin.actions.setup.registerType', plugins: 3 }],
      since: '1.0',
      scope: 'any',
    },
    renderParams: {
      summary: 'Custom mustache rendering of params for rule actions.',
      replaces: [{ api: 'plugin.actions.setup.registerType', plugins: 3 }],
      since: '1.0',
      scope: 'any',
    },
    hook: {
      summary: 'Pre-save, post-save and post-delete hooks.',
      replaces: [{ api: 'plugin.actions.setup.registerType', plugins: 3 }],
      since: '1.0',
      scope: 'request',
    },
  },
  hostCalls: {
    listConnectors: {
      summary: 'Connectors visible to the current user.',
      replaces: [
        { api: 'type.ActionsClient.getAll', plugins: 13 },
        { api: 'plugin.actions.start.getActionsClientWithRequest', plugins: 17 },
      ],
      since: '1.0',
      scope: 'request',
    },
    getConnector: {
      summary: 'One connector by id.',
      replaces: [{ api: 'type.ActionsClient.get', plugins: 10 }],
      since: '1.0',
      scope: 'request',
    },
    getConnectors: {
      summary: 'Several connectors by id.',
      replaces: [{ api: 'type.ActionsClient.getBulk', plugins: 4 }],
      since: '1.0',
      scope: 'request',
    },
    executeConnector: {
      summary: 'Run a connector and wait for the result.',
      replaces: [
        { api: 'type.ActionsClient.execute', plugins: 9 },
        { api: 'plugin.actions.start.getUnsecuredActionsClient', plugins: 4 },
      ],
      since: '1.0',
      scope: 'any',
      permission: 'actions.unsecuredExecute',
    },
    listConnectorTypes: {
      summary: 'Connector types with enablement.',
      replaces: [{ api: 'type.ActionsClient.listTypes', plugins: 8 }],
      since: '1.0',
      scope: 'any',
    },
  },
  permissions: [
    {
      name: 'actions.unsecuredExecute',
      summary: 'Run connectors without a user, as getUnsecuredActionsClient does today.',
    },
  ],
  coveredWithoutOperation: [
    {
      api: 'plugin.actions.requestContext.getActionsClient',
      plugins: 4,
      how: 'The request scope is the client. Host calls run as the scope principal.',
    },
  ],
  omitted: [
    {
      api: 'type.ActionsClient.create',
      plugins: 4,
      reason:
        'Connector CRUD stays in the actions HTTP API and UI. 4 plugins create connectors programmatically; they call the public API through a route.',
    },
    {
      api: 'type.ActionsClient.delete',
      plugins: 4,
      reason: 'Same as create.',
    },
    {
      api: 'type.ActionsClient.isSystemAction',
      plugins: 3,
      reason: 'Available as `isSystemAction` on ConnectorSummary.',
    },
    {
      api: 'type.ActionsClient.bulkEnqueueExecution',
      plugins: 2,
      reason:
        'Queued execution from outside a rule. Candidate for 1.1 once the queue semantics (idempotency keys, space) are specified.',
    },
    {
      api: 'plugin.actions.start.getActionsAuthorizationWithRequest',
      plugins: 2,
      reason: 'Authorization runs inside the host calls.',
    },
    {
      api: 'type.ActionsClient.getConnectorSpec',
      plugins: 2,
      reason: 'Spec-backed connectors are declared by the actions plugin itself.',
    },
  ],
  notes: [
    'System action types (isSystemActionType, getKibanaPrivileges) are out of 1.0: they run with Kibana privileges on behalf of rules and stay in Kibana.',
    'Connector token storage for OAuth connectors (connectorTokenClient) is a 1.1 candidate: getToken, putToken and deleteTokens scoped to the executing connector.',
    'Sandbox credential injection (getSandboxAuthHeaders, getSandboxHosts) stays in Kibana; a remote type can declare sandbox hosts as data in a later minor.',
  ],
});
