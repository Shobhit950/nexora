import { randomUUID } from 'node:crypto';
import { and, count, eq, sql } from 'drizzle-orm';
import { db } from '../config/db';
import { enableHttpRequest } from '../config/env';
import { scheduleOccurrences, users, workflows, workflowSchedules } from '../db/schema';
import type { ExecutionTransaction } from '../services/execution-history.service';
import { nextOccurrence } from './next-occurrence';
import { scheduleTimezone } from './schedule-config';
import { scheduleEdit, scheduleGraphEligibility } from './schedule-policy';

type Workflow = typeof workflows.$inferSelect;
type Schedule = typeof workflowSchedules.$inferSelect;
const scheduleLimit = 50;

export class WorkflowScheduleError extends Error {
  constructor(readonly status: 409 | 422, message: string) { super(message); }
}

function scheduleStatus(workflow: Workflow, schedule: Schedule | null | undefined) {
  const eligibility = scheduleGraphEligibility(workflow, enableHttpRequest);
  const enabled = eligibility.state === 'ready' && schedule?.enabled === true && workflow.status === 'active';
  return {
    scheduleId: schedule?.id ?? null,
    state: eligibility.state === 'ready' ? (enabled ? 'enabled' : 'disabled') : eligibility.state,
    enabled,
    activationEnabled: schedule?.enabled ?? false,
    reason: eligibility.state === 'ready' ? null : eligibility.reason,
    timezone: eligibility.state === 'ready' ? scheduleTimezone(eligibility.config) : null,
    nextRunAt: enabled ? schedule?.nextRunAt ?? null : null,
    lastRunAt: schedule?.lastRunAt ?? null,
    workflowStatus: schedule?.enabled && !enabled ? 'inactive' : workflow.status,
  };
}

export async function getWorkflowSchedule(userId: string, workflowId: string) {
  const [row] = await db.select({ workflow: workflows, schedule: workflowSchedules }).from(workflows)
    .leftJoin(workflowSchedules, eq(workflowSchedules.workflowId, workflows.id))
    .where(and(eq(workflows.id, workflowId), eq(workflows.userId, userId)));
  return row && scheduleStatus(row.workflow, row.schedule);
}

export async function databaseNow(tx: ExecutionTransaction): Promise<Date> {
  // Raw Drizzle queries return PostgreSQL timestamps as strings. Request epoch milliseconds explicitly.
  const result = await tx.execute<{ now_ms: number }>(
    sql`select (extract(epoch from clock_timestamp()) * 1000)::double precision as now_ms`,
  );
  const milliseconds = result.rows[0]?.now_ms;
  if (typeof milliseconds !== 'number' || !Number.isFinite(milliseconds)) {
    throw new Error('Database did not return the scheduling time.');
  }
  return new Date(milliseconds);
}

export async function abandonPendingClaim(tx: ExecutionTransaction, scheduleId: string) {
  await tx.update(scheduleOccurrences).set({ state: 'abandoned' })
    .where(and(eq(scheduleOccurrences.scheduleId, scheduleId), eq(scheduleOccurrences.state, 'claimed')));
}

export async function disableSchedule(tx: ExecutionTransaction, schedule: Schedule, workflow: Workflow, now: Date) {
  const [updated] = await tx.update(workflowSchedules)
    .set({ enabled: false, nextRunAt: null, revision: randomUUID(), updatedAt: now })
    .where(eq(workflowSchedules.id, schedule.id)).returning();
  await abandonPendingClaim(tx, schedule.id);
  await tx.update(workflows).set({ status: 'inactive', updatedAt: workflow.updatedAt })
    .where(eq(workflows.id, workflow.id));
  return updated;
}

export async function setWorkflowSchedule(
  userId: string, workflowId: string, change: { enabled: false } | { enabled: true; workflowVersion: string },
) {
  return db.transaction(async tx => {
    // Serialize activations across workflows for this owner without blocking FK key-share locks.
    if (change.enabled) {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update');
    }
    const [workflow] = await tx.select().from(workflows)
      .where(and(eq(workflows.id, workflowId), eq(workflows.userId, userId))).for('no key update');
    if (!workflow) return undefined;
    const [current] = await tx.select().from(workflowSchedules).where(eq(workflowSchedules.workflowId, workflow.id));
    if (!change.enabled) {
      if (!current?.enabled) return scheduleStatus(workflow, current);
      const updated = await disableSchedule(tx, current, workflow, await databaseNow(tx));
      return scheduleStatus({ ...workflow, status: 'inactive' }, updated);
    }
    if (new Date(change.workflowVersion).getTime() !== workflow.updatedAt.getTime()) {
      throw new WorkflowScheduleError(409, 'Reload the workflow and review the latest saved graph before enabling.');
    }
    const eligibility = scheduleGraphEligibility(workflow, enableHttpRequest);
    if (eligibility.state !== 'ready') throw new WorkflowScheduleError(422, eligibility.reason);
    if (current?.enabled && workflow.status === 'active') return scheduleStatus(workflow, current);
    if (!current) {
      const [total] = await tx.select({ count: count() }).from(workflowSchedules).where(eq(workflowSchedules.userId, userId));
      if ((total?.count ?? 0) >= scheduleLimit) {
        throw new WorkflowScheduleError(409, 'You can keep up to 50 workflow schedules. Remove a Schedule Trigger to free a slot.');
      }
    }

    const now = await databaseNow(tx);
    const values = { enabled: true, nextRunAt: nextOccurrence(eligibility.config, now), revision: randomUUID(), updatedAt: now };
    const [saved] = await tx.insert(workflowSchedules).values({ ...values, userId, workflowId })
      .onConflictDoUpdate({ target: workflowSchedules.workflowId, set: values }).returning();
    await tx.update(workflows).set({ status: 'active', updatedAt: workflow.updatedAt }).where(eq(workflows.id, workflow.id));
    return scheduleStatus({ ...workflow, status: 'active' }, saved);
  });
}

/** Caller holds the workflow lock. Return a workflow status change to persist with the graph. */
export async function syncScheduleAfterEdit(tx: ExecutionTransaction, previous: Workflow, edited: Workflow, disable: boolean) {
  const hasTrigger = (workflow: Workflow) => workflow.nodes.some(node => node.type === 'scheduleTrigger');
  if (!hasTrigger(previous) && !hasTrigger(edited)) return;
  const [schedule] = await tx.select().from(workflowSchedules).where(eq(workflowSchedules.workflowId, previous.id));
  if (!schedule) return;
  if (!hasTrigger(edited)) {
    await tx.delete(workflowSchedules).where(eq(workflowSchedules.id, schedule.id));
    return 'inactive' as const;
  }
  if (!schedule.enabled || !schedule.nextRunAt) return;

  const now = await databaseNow(tx);
  const graph = ({ nodes, edges }: Workflow) => ({ nodes, edges });
  const change = scheduleEdit(graph(previous), graph(edited), { nextRunAt: schedule.nextRunAt }, disable, enableHttpRequest, now);
  if (change.kind === 'disable') {
    await disableSchedule(tx, schedule, previous, now);
    return 'inactive' as const;
  }
  if (change.kind === 'revise') {
    await tx.update(workflowSchedules).set({ revision: randomUUID(), nextRunAt: change.nextRunAt, updatedAt: now })
      .where(eq(workflowSchedules.id, schedule.id));
    await abandonPendingClaim(tx, schedule.id);
  }
}
