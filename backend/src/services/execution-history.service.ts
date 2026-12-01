import { and, asc, count, eq, sql } from 'drizzle-orm';
import { db } from '../config/db';
import { prepareExecutionHistory } from '../db/execution-history.mapper';
import type { ExecutionDetailsResponse, ExecutionHistoryListResponse } from '../db/execution-history.types';
import { executions, executionSteps, workflows } from '../db/schema';
import type { WorkflowJsonValue } from '../db/workflow.types';
import type { ListExecutionsInput } from '../validators/execution-history.validator';
import type { WorkflowRunReport } from './workflow-run.service';

export type ExecutionTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function saveExecution(
  userId: string, input: WorkflowJsonValue, report: WorkflowRunReport,
  onSaved?: (tx: ExecutionTransaction, id: string) => Promise<void>,
) {
  const { execution, steps } = prepareExecutionHistory(userId, input, report);

  return db.transaction(async tx => {
    // A workflow can be deleted while the engine runs. Lock it only while saving history.
    const [workflow] = await tx.select({ id: workflows.id }).from(workflows)
      .where(and(eq(workflows.id, report.workflowId), eq(workflows.userId, userId)))
      .for('key share');
    const [saved] = await tx.insert(executions)
      .values({ ...execution, workflowId: workflow?.id ?? null })
      .returning({ id: executions.id });
    if (!saved) throw new Error('Execution insert returned no row');

    if (steps.length > 0) {
      await tx.insert(executionSteps).values(steps.map(step => ({ ...step, executionId: saved.id })));
    }
    await onSaved?.(tx, saved.id);
    return saved.id;
  });
}

function serializeTiming<T extends { startedAt: Date; finishedAt: Date }>({ startedAt, finishedAt, ...row }: T) {
  return { ...row, startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString() };
}

export async function listExecutions(
  userId: string, { workflowId, status, page, limit }: ListExecutionsInput,
): Promise<ExecutionHistoryListResponse> {
  const where = and(
    eq(executions.userId, userId),
    workflowId ? eq(executions.workflowId, workflowId) : undefined,
    status ? eq(executions.status, status) : undefined,
  );

  return db.transaction(async tx => {
    const rows = await tx.query.executions.findMany({
      columns: { userId: false, input: false, output: false, errorMessage: false },
      where,
      orderBy: [sql`${executions.startedAt} desc nulls last`, sql`${executions.id} desc nulls last`],
      limit,
      offset: (page - 1) * limit,
    });
    const [result] = await tx.select({ total: count() }).from(executions).where(where);
    const total = result?.total ?? 0;
    return {
      items: rows.map(({ createdAt, ...row }) => ({ ...serializeTiming(row), createdAt: createdAt.toISOString() })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

export async function getExecution(userId: string, id: string): Promise<ExecutionDetailsResponse | undefined> {
  const row = await db.query.executions.findFirst({
    where: and(eq(executions.id, id), eq(executions.userId, userId)),
    columns: { userId: false },
    with: { steps: { columns: { executionId: false }, orderBy: [asc(executionSteps.stepOrder)] } },
  });
  if (!row) return undefined;

  const { createdAt, steps, ...execution } = row;
  return { ...serializeTiming(execution), createdAt: createdAt.toISOString(), steps: steps.map(serializeTiming) };
}
