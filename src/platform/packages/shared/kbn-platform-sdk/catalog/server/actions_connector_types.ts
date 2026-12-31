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
 *    system notifications). The scope deadline is the smaller of the type's `timeout`, the actions
 *    task timeout (5m by default) and, for request scopes, the route timeout.
 * 4. The plugin calls out through `http.outbound@1` (or Elasticsearch through `elasticsearch@1`)
 *    with the scope token. Kibana applies proxy, TLS and allowlist policy and counts request body
 *    bytes for this execution. The plugin does nothing for usage telemetry.
 * 5. The plugin returns `ConnectorExecuteResult`. Kibana adds `actionId`, writes the event log
 *    entry, and for queued executions maps `retry` onto Task Manager retries, capped at
 *    `maxAttempts`.
 *
 * Failure mapping. A thrown error (any error envelope) becomes
 * `{ status: 'error', message, retry: false, errorSource: 'framework' }` unless the envelope has
 * `details.retry` or `details.errorSource`. A callback timeout (`timeout`) or an unreachable
 * process (`unavailable`) becomes `{ status: 'error', retry: true, errorSource: 'framework' }`, so
 * a restarting plugin process does not lose queued notifications.
 *
 * Delivery is at least once. A queued execution can be retried after a timeout even if the plugin
 * finished the work. `executionId` is stable across retries of the same execution so the plugin can
 * deduplicate where the third party supports idempotency keys.
 *
 * Cancellation. Kibana aborts the callback HTTP request when the scope closes (deadline, Task
 * Manager cancel, the end user request aborted). The runtime turns that into an `AbortSignal`;
 * in-flight `http.outbound` calls of the scope are aborted by the host at the same moment.
 *
 * Secrets. Decrypted secrets cross the boundary in the callback body, because the plugin cannot run
 * the connector without them. The host sends a connector's secrets only to the plugin that declared
 * its type, only inside `execute`, `validate` and hook callbacks, and never logs bodies. `url`
 * placement over plain http is refused off loopback (already a protocol 1 rule).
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
 * most common `customValidator`: 11 stack connector types (Teams, Slack, webhook, xMatters,
 * PagerDuty, Torq, Jira, Swimlane and others) call `ensureUriAllowed` on configured URLs.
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
  escape?: 'none' | 'json' | 'markdown' | 'slack';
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
  /** Task Manager attempts for queued executions. Capped by `xpack.actions.maxAttempts`. */
  maxAttempts?: number;
  /** Upper bound for 1 execution, a duration string such as `60s`. Capped by the actions task timeout. */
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
  /** Stable across retries of 1 queued execution. */
  executionId: string;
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
   * `true` to retry with Task Manager's backoff, an epoch millis to retry at that time (today a
   * `Date`), `false` or absent to stop.
   */
  retry?: boolean | EpochMillis;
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
   * (2 plugins). stack_connectors alone registers 34 types through these.
   */
  execute(input: ConnectorExecuteInput): Promise<ConnectorExecuteResult>;
  /**
   * Custom validation beyond JSON Schema and URL fields. Called only for types that list
   * `validate` in `callbacks`.
   *
   * Replaces `validate.*.customValidator` of types registered with
   * `plugin.actions.setup.registerType` (3 plugins).
   */
  validate(input: ConnectorValidateInput): Promise<ConnectorValidateResult>;
  /**
   * Custom mustache rendering of params for rule actions. Called only for types that set
   * `templating.custom`.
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
  /** Defaults to the current user (request scope). `internal` needs `actions.unsecuredExecute`. */
  as?: 'currentUser' | 'internal';
  /** For `as: internal`: the saved object or notification that requested the execution. */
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
