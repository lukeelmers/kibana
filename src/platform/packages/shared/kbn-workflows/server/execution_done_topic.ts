/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { Topic } from '@kbn/core/server';
import type { ExecutionStatusUnion } from '../types/latest';

/** Published by the execution engine once an execution reaches a terminal status. */
export interface WorkflowExecutionDoneData {
  executionId: string;
  workflowId: string;
  spaceId: string;
  status: ExecutionStatusUnion;
}

export type WorkflowExecutionDoneTopic = Topic<
  WorkflowExecutionDoneData,
  'workflows.executionDone'
>;
