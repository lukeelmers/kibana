/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { IsoDateString, JsonObject, None } from '../types';
import { defineModule } from '../types';

/**
 * alerting.rules@1
 *
 * Reading and managing rules as the current user, the subset of `RulesClient` that more than 3
 * plugins call. The audit files these under domain APIs; they are host calls with plain data and
 * fit without redesign. Authorization is the rules client's, unchanged.
 */

export interface RuleWire {
  id: string;
  name: string;
  ruleTypeId: string;
  consumer: string;
  enabled: boolean;
  tags: string[];
  params: JsonObject;
  schedule: { interval: string };
  actions: JsonObject[];
  createdAt: IsoDateString;
  updatedAt: IsoDateString;
  executionStatus?: JsonObject;
  lastRun?: JsonObject;
}

export interface FindRulesParams {
  /** KQL filter, as `options.filter` today. */
  filter?: string;
  search?: string;
  searchFields?: string[];
  page?: number;
  perPage?: number;
  sortField?: string;
  sortOrder?: 'asc' | 'desc';
  ruleTypeIds?: string[];
  consumers?: string[];
}

export interface BulkRulesParams {
  ids?: string[];
  filter?: string;
}

export interface BulkRulesResult {
  rules: RuleWire[];
  errors: Array<{ message: string; rule: { id: string; name?: string } }>;
  total: number;
}

export interface AlertingRulesHostCalls {
  /**
   * Replaces `type.RulesClient.find` (11 plugins) and `type.RulesClient.findRules` (4 plugins) on
   * clients from `plugin.alerting.start.getRulesClientWithRequest` (7 plugins) and
   * `plugin.alerting.requestContext.getRulesClient` (6 plugins).
   */
  find(
    params: FindRulesParams
  ): Promise<{ data: RuleWire[]; total: number; page: number; perPage: number }>;
  /** Replaces `type.RulesClient.get` (5 plugins) and `type.RulesClient.getRule` (3 plugins). */
  get(params: { id: string }): Promise<{ rule: RuleWire }>;
  /** Replaces `type.RulesClient.bulkDeleteRules` (8 plugins). */
  bulkDelete(params: BulkRulesParams): Promise<BulkRulesResult>;
  /** Replaces `type.RulesClient.bulkDisableRules` (6 plugins) and `type.RulesClient.disableRule` (4 plugins). */
  bulkDisable(params: BulkRulesParams & { untrack?: boolean }): Promise<BulkRulesResult>;
  /** Replaces `type.RulesClient.bulkEnableRules` (4 plugins) and `type.RulesClient.enableRule` (4 plugins). */
  bulkEnable(params: BulkRulesParams): Promise<BulkRulesResult>;
  /**
   * Replaces `type.RulesClient.create` (4 plugins) and `type.RulesClient.bulkCreateRules`
   * (4 plugins).
   */
  create(params: {
    rules: Array<
      Omit<RuleWire, 'id' | 'createdAt' | 'updatedAt' | 'executionStatus' | 'lastRun'> & {
        id?: string;
      }
    >;
  }): Promise<BulkRulesResult>;
}

export const ALERTING_RULES_MODULE = defineModule<AlertingRulesHostCalls, None, None>({
  name: 'alerting.rules',
  side: 'server',
  version: '1.0',
  status: 'specified',
  kinds: ['host_calls'],
  owner: '@elastic/response-ops',
  description: 'Find, read, create, enable, disable and delete rules as the current user.',
  contributions: {},
  hostCalls: {
    find: {
      summary: 'Find rules.',
      replaces: [
        { api: 'type.RulesClient.find', plugins: 11 },
        { api: 'type.RulesClient.findRules', plugins: 4 },
        { api: 'plugin.alerting.start.getRulesClientWithRequest', plugins: 7 },
        { api: 'plugin.alerting.requestContext.getRulesClient', plugins: 6 },
      ],
      since: '1.0',
      scope: 'request',
    },
    get: {
      summary: 'Read 1 rule.',
      replaces: [
        { api: 'type.RulesClient.get', plugins: 5 },
        { api: 'type.RulesClient.getRule', plugins: 3 },
      ],
      since: '1.0',
      scope: 'request',
    },
    bulkDelete: {
      summary: 'Delete rules.',
      replaces: [{ api: 'type.RulesClient.bulkDeleteRules', plugins: 8 }],
      since: '1.0',
      scope: 'request',
    },
    bulkDisable: {
      summary: 'Disable rules.',
      replaces: [
        { api: 'type.RulesClient.bulkDisableRules', plugins: 6 },
        { api: 'type.RulesClient.disableRule', plugins: 4 },
      ],
      since: '1.0',
      scope: 'request',
    },
    bulkEnable: {
      summary: 'Enable rules.',
      replaces: [
        { api: 'type.RulesClient.bulkEnableRules', plugins: 4 },
        { api: 'type.RulesClient.enableRule', plugins: 4 },
      ],
      since: '1.0',
      scope: 'request',
    },
    create: {
      summary: 'Create rules.',
      replaces: [
        { api: 'type.RulesClient.create', plugins: 4 },
        { api: 'type.RulesClient.bulkCreateRules', plugins: 4 },
      ],
      since: '1.0',
      scope: 'request',
    },
  },
  callbacks: {},
  permissions: [],
  omitted: [
    { api: 'type.RulesClient.getTags', plugins: 3, reason: 'Long tail.' },
    { api: 'type.RulesClient.update', plugins: 2, reason: '1.1 candidate with updateRule.' },
    {
      api: 'type.RulesClient.scheduleBackfill',
      plugins: 2,
      reason: 'Gap and backfill APIs are Security and ResponseOps internals.',
    },
    {
      api: 'plugin.ruleRegistry.start.getRacClientWithRequest',
      plugins: 9,
      reason:
        'Alerts-as-data reads for UIs. 1.1 candidate as alerting.alerts once the rule registry consolidation lands.',
    },
  ],
});
