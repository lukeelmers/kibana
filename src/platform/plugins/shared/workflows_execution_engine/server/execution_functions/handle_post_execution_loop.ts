/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { CloudSetup } from '@kbn/cloud-plugin/server';
import type { Logger, PubSubStart } from '@kbn/core/server';
import { defineTopic } from '@kbn/core/server';
import { isTerminalStatus } from '@kbn/workflows';
import type { WorkflowExecutionDoneTopic } from '@kbn/workflows/server';
import { resumeSyncParentIfNeeded } from './resume_sync_parent_if_needed';
import { drainConcurrencyQueueSlots } from '../concurrency/concurrency_queue_drainer';
import type { WorkflowsMeteringService } from '../metering';
import type { StepExecutionRepository } from '../repositories/step_execution_repository';
import type { WorkflowExecutionRepository } from '../repositories/workflow_execution_repository';
import type { InternalResumeWorkflowExecution } from '../types';
import {
  getWorkflowWakeTaskId,
  type WorkflowTaskManager,
} from '../workflow_task_manager/workflow_task_manager';

export const executionDoneTopic =
  defineTopic<WorkflowExecutionDoneTopic>('workflows.executionDone');

// Set at plugin start, so every run and resume path publishes without threading it through.
let pubsub: PubSubStart | undefined;
export const setExecutionDonePubSub = (start: PubSubStart) => {
  pubsub = start;
};

export async function handlePostExecutionLoop({
  workflowRunId,
  spaceId,
  logger,
  workflowExecutionRepository,
  stepExecutionRepository,
  internalResumeWorkflowExecution,
  workflowTaskManager,
  meteringService,
  cloudSetup,
}: {
  workflowRunId: string;
  spaceId: string;
  logger: Logger;
  workflowExecutionRepository: WorkflowExecutionRepository;
  stepExecutionRepository?: StepExecutionRepository;
  internalResumeWorkflowExecution?: InternalResumeWorkflowExecution;
  workflowTaskManager?: WorkflowTaskManager;
  meteringService?: WorkflowsMeteringService;
  cloudSetup?: CloudSetup;
}): Promise<void> {
  const finalExecution = await workflowExecutionRepository
    .getWorkflowExecutionById(workflowRunId, spaceId)
    .catch((err) => {
      logger.warn(
        `Failed to fetch execution after loop (execution=${workflowRunId}): ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return null;
    });

  if (!finalExecution) return;

  if (pubsub && isTerminalStatus(finalExecution.status)) {
    const { id: executionId, workflowId, status } = finalExecution;
    const bus = pubsub;
    // Best-effort, and never in the way of the cleanup below, even if `publish` throws.
    void Promise.resolve()
      .then(() =>
        bus.publish(executionDoneTopic, {
          id: `${executionId}:${status}`,
          data: { executionId, workflowId, spaceId, status },
        })
      )
      .catch((err) => logger.warn(`Failed to publish execution done (${executionId}): ${err}`));
  }

  let queueCleanupFailed = false;
  if (finalExecution && isTerminalStatus(finalExecution.status)) {
    const concurrency = finalExecution.workflowDefinition?.settings?.concurrency;
    const groupKey = finalExecution.concurrencyGroupKey;
    if (concurrency?.strategy === 'queue' && groupKey && workflowTaskManager) {
      try {
        await drainConcurrencyQueueSlots({
          workflowExecutionRepository,
          workflowTaskManager,
          logger,
          spaceId,
          concurrencyGroupKey: groupKey,
          concurrencySettings: concurrency,
        });
      } catch (drainErr) {
        queueCleanupFailed = true;
        logger.debug(
          `Concurrency queue drain after terminal failed for execution ${workflowRunId}: ${
            drainErr instanceof Error ? drainErr.message : String(drainErr)
          }`
        );
      }
    }
  }

  if (finalExecution) {
    await resumeSyncParentIfNeeded({
      childExecution: finalExecution,
      throwOnFailure: finalExecution.context?.serviceAccountFailureCleanupPending === true,
      spaceId,
      internalResumeWorkflowExecution,
      workflowExecutionRepository,
      stepExecutionRepository,
      workflowTaskManager,
      logger,
    });
  }

  if (meteringService && finalExecution) {
    void meteringService.reportWorkflowExecution(finalExecution, cloudSetup).catch((err) => {
      logger.warn(
        `Failed to report metering (execution=${workflowRunId}): ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    });
  }
  if (finalExecution.context?.serviceAccountFailureCleanupPending) {
    if (queueCleanupFailed) {
      throw new Error(
        `Concurrency queue cleanup is still pending for workflow execution ${workflowRunId}.`
      );
    }
    await workflowExecutionRepository.updateWorkflowExecution({
      id: finalExecution.id,
      context: { ...finalExecution.context, serviceAccountFailureCleanupPending: false },
    });
  }

  if (isTerminalStatus(finalExecution.status) && workflowTaskManager) {
    // Best-effort: the retained wake task removes anything left behind once the execution is terminal.
    // It is left for its own run to delete, since removing it here races its Task Manager claim.
    await workflowTaskManager
      .removeTasksForExecution(workflowRunId, {
        exceptTaskId: getWorkflowWakeTaskId(workflowRunId),
      })
      .catch((err) => {
        logger.warn(
          `Failed to remove Task Manager tasks for terminal execution ${workflowRunId}: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      });
  }
}
