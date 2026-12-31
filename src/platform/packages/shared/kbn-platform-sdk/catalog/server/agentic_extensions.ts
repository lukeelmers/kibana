/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { JsonObject, JsonSchemaObject, JsonValue } from '../types';
import { defineModule } from '../types';

/**
 * agentic.extensions@1
 *
 * Contributions to Agent Builder and Workflows: tools, skills, attachment types, workflow steps and
 * triggers. Each registry belongs to another plugin, so each contribution kind maps to a Registry
 * Extensions point (`agentBuilder.Tool`, `workflowsExtensions.StepDefinition`, ...).
 *
 * Tools and steps are the purest callback case in the catalog: a declared input schema, 1 handler,
 * JSON in and out. Agent Builder already validates tool input against a schema and serializes
 * results for the model, so the zod schema becomes JSON Schema and the handler becomes a callback
 * in the request scope of the conversation's user.
 *
 * Workflow steps overlap with remotable, whose first adopter is the Workflows engine and its step
 * catalogue. The `runStep` callback here is the same contract a remotable step would expose
 * (input, config, context in; output or error out), so 1 step implementation can sit behind either
 * transport. We converge on remotable's step shape where it is settled.
 *
 * What a tool handler gets today. `ToolHandlerContext`
 * (`x-pack/platform/packages/shared/agent-builder/agent-builder-server/tools/handler.ts:92-210`) has
 * about 27 members. Across about 257 tool files the ones that matter for this module are:
 * - `events.sendUiEvent` (7 files) and `events.reportProgress` (3). Both are host calls here.
 * - `prompts` confirmations (17 files) with `stateManager` to resume (5, all security), and handlers
 *   that return `{ prompt }` as an interrupt (`handler.ts:44-72`). Specified here: `runTool` may
 *   return `{ prompt }`, and the next call carries `confirmation` and the saved `state`.
 * - Declarative `confirmation` policies (38 files). Specified as declaration data.
 * - `modelProvider` (20 files outside agent_builder). Those tools call the inference module with
 *   the `executionId` as scope. That needs inference@1 to accept it (1.1 candidate).
 * - `attachments` CRUD (18 files). Not offered in 1.0.
 * - Nested tool calls through `runner` and `toolProvider` (about 3 files, internal to Agent Builder).
 *   Not offered. Those tools stay in process.
 * Tools that need what is not offered stay in Kibana. Their plugins are classified "does not fit"
 * or "small change" in the verified sample, case by case.
 */

export interface ToolDeclaration {
  /** Tool id, e.g. `observability.get_alerts`. Unique across Kibana. */
  id: string;
  description: string;
  /** JSON Schema for the tool input (replaces the zod `schema`). */
  inputSchema: JsonSchemaObject;
  tags?: string[];
  /** MCP annotations (`readOnlyHint`, `destructiveHint`, ...), required for MCP exposure. */
  annotations: JsonObject;
  /**
   * Availability as data. Today `availability` is a handler plus a `cacheMode` (94 files, 51 with
   * `space`). The common checks are the space solution view, product features and license,
   * experimental flags and user privileges. `callback: true` calls `checkToolAvailability` for the
   * rest (privilege checks).
   */
  availability?: {
    minimumLicense?: string;
    uiSettingsFlag?: string;
    solutionViews?: string[];
    requiredFeatures?: string[];
    callback?: boolean;
    cacheMode?: 'global' | 'space' | 'space-user' | 'none';
  };
  /** Ask the user before running: `always`, or only when `destructiveHint` is set. */
  confirmation?: 'always' | 'destructive';
  /** Keep the tool off the MCP server (28 files). */
  excludeFromMcp?: boolean;
  /** Token cap for results sent to the model (8 files). */
  maxResultTokens?: number;
  experimental?: boolean;
}

export interface SkillDeclaration {
  id: string;
  name: string;
  basePath: string;
  description: string;
  /** SKILL.md content. */
  content: string;
  /**
   * Tool ids the skill may use. Today skills can also return tools from `getRegistryTools` and
   * inline tools with handlers from `getInlineTools` (`skills/internal.ts:61-66`, about 29 files in
   * 8 plugins). Inline tools are declared in `agentTools` and run through `runTool`.
   */
  toolIds?: string[];
  referencedContent?: Array<{ name: string; relativePath: string; content: string }>;
}

export interface AttachmentTypeDeclaration {
  id: string;
  /** JSON Schema of the attachment data. */
  dataSchema: JsonSchemaObject;
  /** Call `formatAttachment` to render the attachment for the model. Otherwise JSON is sent. */
  customFormat?: boolean;
}

export interface WorkflowStepDeclaration {
  /** Step type id, e.g. `myplugin.doThing`. */
  id: string;
  label: string;
  description?: string;
  inputSchema: JsonSchemaObject;
  configSchema?: JsonSchemaObject;
  outputSchema?: JsonSchemaObject;
  /** Upper bound per step run, e.g. `5m`. */
  timeout?: string;
}

export interface WorkflowTriggerDeclaration {
  id: string;
  label: string;
  description?: string;
  eventSchema: JsonSchemaObject;
}

export interface AgenticContributions {
  /** Extension point `agentBuilder.Tool`. */
  agentTools: ToolDeclaration[];
  /** Extension point `agentBuilder.Skill`. Data; inline tools are ordinary tools. */
  agentSkills: SkillDeclaration[];
  /** Extension point `agentBuilder.AttachmentType`. */
  agentAttachmentTypes: AttachmentTypeDeclaration[];
  /** Extension point `workflowsExtensions.StepDefinition`. */
  workflowSteps: WorkflowStepDeclaration[];
  /** Extension point `workflowsExtensions.TriggerDefinition`. */
  workflowTriggers: WorkflowTriggerDeclaration[];
  /** Extension point `workflowsExtensions.ManagedWorkflowOwner`. Workflow definitions the plugin owns. */
  managedWorkflows: Array<{ id: string; yaml: string }>;
}

export interface ToolResultWire {
  type: 'resource' | 'tabular_data' | 'query' | 'visualization' | 'error' | 'other';
  data: JsonValue;
  tool_result_id?: string;
}

export interface RunToolInput {
  toolId: string;
  input: JsonObject;
  /** Conversation and round, for logging and progress events. */
  conversationId?: string;
  executionId: string;
  /** The user's answer when this call resumes after a `{ prompt }` result. */
  confirmation?: { status: 'accepted' | 'rejected' };
  /** State the previous call of this execution returned with its prompt (`stateManager` today). */
  state?: JsonObject;
}

/** An interrupt that asks the user before the tool continues. */
export interface ToolPromptWire {
  title: string;
  message: string;
  /** Saved and sent back in `RunToolInput.state` on resume. */
  state?: JsonObject;
}

export interface RunStepInput {
  stepTypeId: string;
  input: JsonObject;
  config?: JsonObject;
  workflowId: string;
  executionId: string;
  stepId: string;
}

export interface AgenticCallbacks {
  /**
   * Runs 1 tool call in the request scope of the conversation's user.
   *
   * Replaces the `handler` of tools registered with `plugin.agentBuilder.setup.tools.register`
   * (16 plugins).
   */
  runTool(
    input: RunToolInput
  ): Promise<
    | { results: ToolResultWire[]; prompt?: undefined }
    | { results?: undefined; prompt: ToolPromptWire }
  >;
  /**
   * Formats an attachment for the model. Called only for types with `customFormat`.
   *
   * Replaces the formatting functions of types registered with
   * `plugin.agentBuilder.setup.attachments.registerType` (19 plugins).
   */
  formatAttachment(input: {
    attachmentTypeId: string;
    data: JsonObject;
  }): Promise<{ text: string }>;
  /**
   * Runs 1 workflow step. Request scope of the workflow's run-as user, or background.
   *
   * Replaces the handler of steps registered with
   * `plugin.workflowsExtensions.setup.registerStepDefinition` (17 plugins).
   */
  runStep(input: RunStepInput): Promise<{ output: JsonValue }>;
  /**
   * Proposed. Availability check for tools that declare `availability.callback`, in the scope of
   * the user and space. Kibana caches the answer per `cacheMode`.
   */
  checkToolAvailability(input: {
    toolId: string;
  }): Promise<{ status: 'available' | 'unavailable'; reason?: string }>;
}

export interface AgenticHostCalls {
  /**
   * Emits a progress message for the running tool call (shown in the conversation).
   *
   * Replaces the `events` emitter on the tool handler context of
   * `plugin.agentBuilder.setup.tools.register` (16 plugins).
   */
  reportToolProgress(params: { executionId: string; message: string }): Promise<void>;
  /**
   * Proposed. Sends a UI event for the running tool call (`events.sendUiEvent`, 7 files).
   */
  sendToolUiEvent(params: { executionId: string; event: string; data: JsonObject }): Promise<void>;
  /**
   * Emits a workflow trigger event the plugin declared.
   *
   * Replaces `type.workflowsExtensions:getClient.emitEvent` (4 plugins).
   */
  emitTriggerEvent(params: { triggerId: string; event: JsonObject }): Promise<void>;
}

export const AGENTIC_EXTENSIONS_MODULE = defineModule<
  AgenticHostCalls,
  AgenticCallbacks,
  AgenticContributions
>({
  name: 'agentic.extensions',
  side: 'server',
  version: '1.0',
  status: 'specified',
  kinds: ['manifest', 'callbacks', 'host_calls'],
  owner: '@elastic/workchat-eng',
  description: 'Agent Builder tools, skills and attachment types; workflow steps and triggers.',
  contributions: {
    agentTools: {
      summary: 'Tool declarations with JSON Schema input.',
      replaces: [{ api: 'plugin.agentBuilder.setup.tools.register', plugins: 16 }],
      since: '1.0',
      extensionPoint: 'agentBuilder.Tool',
    },
    agentSkills: {
      summary: 'Skills as data.',
      replaces: [{ api: 'plugin.agentBuilder.setup.skills.register', plugins: 18 }],
      since: '1.0',
      extensionPoint: 'agentBuilder.Skill',
    },
    agentAttachmentTypes: {
      summary: 'Attachment type declarations.',
      replaces: [{ api: 'plugin.agentBuilder.setup.attachments.registerType', plugins: 19 }],
      since: '1.0',
      extensionPoint: 'agentBuilder.AttachmentType',
    },
    workflowSteps: {
      summary: 'Workflow step declarations.',
      replaces: [{ api: 'plugin.workflowsExtensions.setup.registerStepDefinition', plugins: 17 }],
      since: '1.0',
      extensionPoint: 'workflowsExtensions.StepDefinition',
    },
    workflowTriggers: {
      summary: 'Workflow trigger declarations.',
      replaces: [{ api: 'plugin.workflowsExtensions.setup.registerTriggerDefinition', plugins: 9 }],
      since: '1.0',
      extensionPoint: 'workflowsExtensions.TriggerDefinition',
    },
    managedWorkflows: {
      summary: 'Workflows owned by the plugin.',
      replaces: [
        { api: 'plugin.workflowsExtensions.setup.registerManagedWorkflowOwner', plugins: 12 },
      ],
      since: '1.0',
      extensionPoint: 'workflowsExtensions.ManagedWorkflowOwner',
    },
  },
  callbacks: {
    runTool: {
      summary: 'Run 1 tool call.',
      replaces: [{ api: 'plugin.agentBuilder.setup.tools.register', plugins: 16 }],
      since: '1.0',
      scope: 'request',
    },
    formatAttachment: {
      summary: 'Format an attachment for the model.',
      replaces: [{ api: 'plugin.agentBuilder.setup.attachments.registerType', plugins: 19 }],
      since: '1.0',
      scope: 'any',
    },
    runStep: {
      summary: 'Run 1 workflow step.',
      replaces: [{ api: 'plugin.workflowsExtensions.setup.registerStepDefinition', plugins: 17 }],
      since: '1.0',
      scope: 'any',
    },
    checkToolAvailability: {
      summary: 'Availability check for a tool.',
      replaces: [],
      since: '1.0',
      scope: 'request',
    },
  },
  hostCalls: {
    reportToolProgress: {
      summary: 'Progress message for a running tool call.',
      replaces: [{ api: 'plugin.agentBuilder.setup.tools.register', plugins: 16 }],
      since: '1.0',
      scope: 'request',
    },
    sendToolUiEvent: {
      summary: 'UI event for a running tool call.',
      replaces: [],
      since: '1.0',
      scope: 'request',
    },
    emitTriggerEvent: {
      summary: 'Emit a declared workflow trigger event.',
      replaces: [{ api: 'type.workflowsExtensions:getClient.emitEvent', plugins: 4 }],
      since: '1.0',
      scope: 'any',
    },
  },
  permissions: [],
  omitted: [
    {
      api: 'plugin.agentBuilder.setup.hooks.register',
      plugins: 2,
      reason: 'Hooks run inside the agent loop on every round; they stay in-process.',
    },
    {
      api: 'plugin.agentBuilder.setup.agents.register',
      plugins: 1,
      reason: 'Agents are data in Agent Builder already; 1.1 candidate as a contribution kind.',
    },
    {
      api: 'plugin.workflowsManagement.setup.management',
      plugins: 14,
      reason:
        'Workflow management client. Workflows owns it and is converging with remotable; we do not specify a competing client.',
    },
    {
      api: 'plugin.workflowsExtensions.start.getClient',
      plugins: 12,
      reason: 'Same as workflowsManagement.',
    },
  ],
  notes: [
    'The tool handler context has 20 members (tool provider, runner, result store, prompts, state manager). 1.0 offers the data plane only (Elasticsearch, saved objects, inference through their modules). Tools that call other tools or prompt the user stay in-process.',
  ],
});
