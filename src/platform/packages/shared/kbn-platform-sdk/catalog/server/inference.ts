/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { JsonObject, JsonSchemaObject, JsonValue, None } from '../types';
import { defineModule } from '../types';

/**
 * inference@1
 *
 * The audit defers inference from v0 (18 plugins). We specify the non-streaming half now because
 * Agent Builder tools and rule types that summarize need it, and because it is where a remote
 * plugin would otherwise be tempted to hold LLM credentials itself. Kibana keeps the connectors,
 * credentials, the feature-to-endpoint resolution and the telemetry.
 *
 * Streaming chat completion (`stream: true`, Observables of chunks) needs a streaming transport
 * that protocol 1 does not have. Until then plugins that stream stay in-process.
 */

export interface InferenceConnectorWire {
  connectorId: string;
  name: string;
  type: string;
  config: JsonObject;
  capabilities?: JsonObject;
}

export interface ChatMessageWire {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  toolCalls?: Array<{ toolCallId: string; function: { name: string; arguments: JsonObject } }>;
  toolCallId?: string;
  name?: string;
}

export interface ChatCompleteParams {
  connectorId?: string;
  /** Resolve the endpoint for a registered feature instead of a connector id. */
  featureId?: string;
  system?: string;
  messages: ChatMessageWire[];
  tools?: Record<string, { description: string; schema?: JsonSchemaObject }>;
  toolChoice?: 'auto' | 'none' | 'required' | { function: string };
  temperature?: number;
  modelName?: string;
}

export interface ChatCompleteResult {
  content: string;
  toolCalls: Array<{ toolCallId: string; function: { name: string; arguments: JsonValue } }>;
  tokens?: { prompt: number; completion: number; total: number };
}

/** `InferenceFeatureConfig` of the inference management plugin, already plain data. */
export interface InferenceFeatureDeclaration {
  featureId: string;
  parentFeatureId?: string;
  featureName: string;
  featureDescription: string;
  taskType: string;
  maxNumberOfEndpoints?: number;
  recommendedEndpoints: Array<string | { id: string; parameters?: JsonObject }>;
  isTechPreview?: boolean;
  isBeta?: boolean;
  ignoreGlobalDefault?: boolean;
  allowTemplateRequiredModels?: boolean;
  isHidden?: boolean;
  visibilityCondition?: { key: string; value: string | number | boolean | null };
}

export interface InferenceContributions {
  /**
   * Inference features the plugin uses. Extension point `searchInferenceEndpoints.Feature`.
   *
   * Replaces `plugin.searchInferenceEndpoints.setup.features.register` (10 plugins).
   */
  inferenceFeatures: InferenceFeatureDeclaration[];
}

export interface InferenceHostCalls {
  /**
   * The endpoints an admin chose for a feature, resolved through parents and the global default.
   *
   * Replaces `plugin.searchInferenceEndpoints.start.endpoints.getForFeature` (7 plugins).
   */
  getEndpointsForFeature(params: {
    featureId: string;
  }): Promise<{ endpoints: Array<{ id: string; parameters?: JsonObject }> }>;
  /**
   * One chat completion, not streamed, as the current user.
   *
   * Replaces `plugin.inference.start.getClient` (14 plugins) for its `chatComplete` method and
   * `plugin.inference.start.getChatModel` (6 plugins).
   */
  chatComplete(params: ChatCompleteParams): Promise<ChatCompleteResult>;
  /**
   * One inference connector by id.
   *
   * Replaces `plugin.inference.start.getConnectorById` (11 plugins).
   */
  getConnector(params: { connectorId: string }): Promise<{ connector: InferenceConnectorWire }>;
  /**
   * The default connector for the scope.
   *
   * Replaces `plugin.inference.start.getDefaultConnector` (7 plugins).
   */
  getDefaultConnector(
    params: Record<string, never>
  ): Promise<{ connector: InferenceConnectorWire | null }>;
  /**
   * Inference connectors visible to the current user.
   *
   * Replaces `plugin.inference.start.getConnectorList` (4 plugins).
   */
  listConnectors(params: Record<string, never>): Promise<{ connectors: InferenceConnectorWire[] }>;
}

export const INFERENCE_MODULE = defineModule<InferenceHostCalls, None, InferenceContributions>({
  name: 'inference',
  side: 'server',
  version: '1.0',
  status: 'specified',
  kinds: ['manifest', 'host_calls'],
  owner: '@elastic/search-ml-ux',
  description:
    'Inference features as data; non-streaming chat completion and connector lookup through Kibana.',
  contributions: {
    inferenceFeatures: {
      summary: 'Inference features and their recommended endpoints.',
      replaces: [{ api: 'plugin.searchInferenceEndpoints.setup.features.register', plugins: 10 }],
      since: '1.0',
      extensionPoint: 'searchInferenceEndpoints.Feature',
    },
  },
  hostCalls: {
    getEndpointsForFeature: {
      summary: 'Endpoints chosen for a feature.',
      replaces: [
        { api: 'plugin.searchInferenceEndpoints.start.endpoints.getForFeature', plugins: 7 },
      ],
      since: '1.0',
      scope: 'any',
    },
    chatComplete: {
      summary: 'One chat completion, not streamed.',
      replaces: [
        { api: 'plugin.inference.start.getClient', plugins: 14 },
        { api: 'plugin.inference.start.getChatModel', plugins: 6 },
      ],
      since: '1.0',
      scope: 'request',
    },
    getConnector: {
      summary: 'One connector by id.',
      replaces: [{ api: 'plugin.inference.start.getConnectorById', plugins: 11 }],
      since: '1.0',
      scope: 'request',
    },
    getDefaultConnector: {
      summary: 'The default connector.',
      replaces: [{ api: 'plugin.inference.start.getDefaultConnector', plugins: 7 }],
      since: '1.0',
      scope: 'request',
    },
    listConnectors: {
      summary: 'Inference connectors.',
      replaces: [{ api: 'plugin.inference.start.getConnectorList', plugins: 4 }],
      since: '1.0',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  omitted: [
    {
      api: 'type.inference:getClient.chatComplete',
      plugins: 2,
      reason: 'Streaming form needs a streaming transport. The non-streaming form is chatComplete.',
    },
  ],
  notes: [
    'getChatModel returns a LangChain model object; plugins that use LangChain wrap chatComplete in a local adapter.',
  ],
});
