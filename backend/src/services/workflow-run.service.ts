import { randomUUID } from 'node:crypto';
import { enableHttpRequest } from '../config/env';
import type { executionSource } from '../db/schema';
import type { WorkflowJsonValue } from '../db/workflow.types';
import { executeWorkflow } from '../engine/execution-engine';
import type { ExecutionResult } from '../engine/execution.types';
import { saveExecution } from './execution-history.service';
import { workflowEmailSender } from './email.service';
import { workflowLeadWriter } from './lead.service';
import { workflowSlackSender } from './slack.service';
import { getWorkflow } from './workflow.service';

export const executionTimeoutMs = 5_000;

export type WorkflowRunReport = ExecutionResult & {
  workflowId: string;
  workflowName: string;
  executionId?: string;
  source?: typeof executionSource.enumValues[number];
};

export class ExecutionPersistenceError extends Error {
  constructor(readonly report: WorkflowRunReport, cause: unknown) {
    super('Unable to save execution history', { cause });
  }
}

export async function runWorkflow(
  userId: string,
  id: string,
  input: WorkflowJsonValue,
  signal: AbortSignal,
): Promise<WorkflowRunReport | undefined> {
  const workflow = await getWorkflow(userId, id);
  if (!workflow) return undefined;

  const result = await executeWorkflow({ nodes: workflow.nodes, edges: workflow.edges }, input, {
    timeoutMs: executionTimeoutMs,
    signal,
    enableHttpRequest,
    writeLead: workflowLeadWriter(workflow),
    sendSlack: workflowSlackSender(workflow.userId),
    sendEmail: workflowEmailSender({
      ownerId: workflow.userId, workflowId: workflow.id, executionId: randomUUID(), trigger: 'manual',
    }),
  });
  const report = { workflowId: workflow.id, workflowName: workflow.name, ...result };
  if (result.status === 'failed' && (
    result.error.code === 'INVALID_GRAPH' || result.error.code === 'INVALID_INPUT' || result.error.code === 'INVALID_TIMEOUT'
  )) return report;

  try {
    const executionId = await saveExecution(workflow.userId, input, report);
    return { ...report, executionId };
  } catch (cause) {
    throw new ExecutionPersistenceError(report, cause);
  }
}
