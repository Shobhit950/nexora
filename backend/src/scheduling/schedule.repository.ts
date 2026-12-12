import { and, asc, eq, gte, inArray, lte, notExists, or, sql } from 'drizzle-orm';
import { db } from '../config/db';
import { enableHttpRequest } from '../config/env';
import { scheduleOccurrences as occurrences, workflows, workflowSchedules as schedules } from '../db/schema';
import { databaseNow, disableSchedule } from './schedule.service';
import { scheduleTimezone } from './schedule-config';
import { claimLeaseMs, dueOccurrence, lateWindowMs, scheduleGraphEligibility } from './schedule-policy';

export type ScheduleClaim = { id: string; workflowId: string; scheduleId: string };
export type StartedOccurrence = {
  workflow: typeof workflows.$inferSelect;
  scheduledAt: Date;
  startedAt: Date;
  timezone: string;
};

const inFlight = sql`${occurrences.state} in ('claimed', 'running')`;

export function createScheduleRepository({ now = databaseNow } = {}) {
  let firstPollAt: Date | undefined;
  return {
    async recoverExpired(limit: number) {
      return db.transaction(async tx => {
        const expired = await tx.select({ id: occurrences.id }).from(occurrences)
          .where(and(inFlight, lte(occurrences.leaseUntil, await now(tx))))
          .orderBy(asc(occurrences.leaseUntil), asc(occurrences.id)).limit(limit).for('update', { skipLocked: true });
        if (expired.length > 0) {
          await tx.update(occurrences).set({ state: 'abandoned' })
            .where(inArray(occurrences.id, expired.map(row => row.id)));
        }
      });
    },

    async claimDue(limit: number): Promise<{ examined: number; claims: ScheduleClaim[] }> {
      return db.transaction(async tx => {
        const time = await now(tx);
        const started = firstPollAt ??= time;
        const lateCutoff = new Date(time.getTime() - lateWindowMs);
        // A new worker leaves recent pre-start occurrences available to workers that
        // were already polling. If none claim them, the late window expires normally.
        const dispatchable = or(gte(schedules.nextRunAt, started), lte(schedules.nextRunAt, lateCutoff));
        const candidates = await tx.select({ workflow: workflows, scheduleId: schedules.id }).from(schedules)
          .innerJoin(workflows, eq(workflows.id, schedules.workflowId))
          .where(and(sql`${schedules.enabled} = true`, lte(schedules.nextRunAt, time), dispatchable,
            notExists(tx.select({ id: occurrences.id }).from(occurrences)
              .where(and(eq(occurrences.scheduleId, schedules.id), inFlight)))))
          .orderBy(asc(schedules.nextRunAt), asc(schedules.id))
          .limit(limit).for('no key update', { of: workflows, skipLocked: true });

        const claims: ScheduleClaim[] = [];
        for (const { workflow, scheduleId } of candidates) {
          // All writers lock the workflow first. Re-read the schedule after acquiring the lock
          // since the join may have seen a version from before a concurrent edit or claim.
          const [schedule] = await tx.select().from(schedules).where(eq(schedules.id, scheduleId));
          if (!schedule?.enabled || !schedule.nextRunAt || schedule.nextRunAt > time) continue;
          if (schedule.nextRunAt < started && schedule.nextRunAt > lateCutoff) continue;
          const eligible = scheduleGraphEligibility(workflow, enableHttpRequest);
          if (eligible.state !== 'ready' || workflow.status !== 'active') {
            await disableSchedule(tx, schedule, workflow, time);
            continue;
          }
          const { claim, nextRunAt } = dueOccurrence(eligible.config, schedule.nextRunAt, time);
          if (claim) {
            const [occurrence] = await tx.insert(occurrences).values({
              scheduleId, revision: schedule.revision, scheduledAt: schedule.nextRunAt,
              claimedAt: time, leaseUntil: new Date(time.getTime() + claimLeaseMs),
            }).onConflictDoNothing({ target: [occurrences.scheduleId, occurrences.revision, occurrences.scheduledAt] })
              .returning({ id: occurrences.id });
            if (occurrence) claims.push({ id: occurrence.id, workflowId: workflow.id, scheduleId });
          }
          await tx.update(schedules).set({ nextRunAt, updatedAt: time }).where(eq(schedules.id, scheduleId));
        }
        return { examined: candidates.length, claims };
      });
    },

    async begin(claim: ScheduleClaim): Promise<StartedOccurrence | undefined> {
      return db.transaction(async tx => {
        const [workflow] = await tx.select().from(workflows).where(eq(workflows.id, claim.workflowId)).for('no key update');
        if (!workflow) return;
        const [schedule] = await tx.select().from(schedules)
          .where(and(eq(schedules.id, claim.scheduleId), eq(schedules.workflowId, workflow.id)));
        const [occurrence] = await tx.select().from(occurrences)
          .where(and(eq(occurrences.id, claim.id), eq(occurrences.scheduleId, claim.scheduleId))).for('update');
        if (!occurrence || occurrence.state !== 'claimed') return;

        const time = await now(tx);
        const eligible = scheduleGraphEligibility(workflow, enableHttpRequest);
        if (eligible.state !== 'ready' && schedule?.enabled) {
          await disableSchedule(tx, schedule, workflow, time);
          return;
        }
        if (!schedule?.enabled || schedule.revision !== occurrence.revision || workflow.status !== 'active' ||
            eligible.state !== 'ready' || occurrence.leaseUntil <= time ||
            time.getTime() - occurrence.scheduledAt.getTime() >= lateWindowMs) {
          await tx.update(occurrences).set({ state: 'abandoned' }).where(eq(occurrences.id, claim.id));
          return;
        }

        await tx.update(occurrences)
          .set({ startedAt: time, state: 'running', leaseUntil: new Date(time.getTime() + claimLeaseMs) })
          .where(eq(occurrences.id, claim.id));
        await tx.update(schedules).set({ lastRunAt: time, updatedAt: time }).where(eq(schedules.id, schedule.id));
        return { workflow, scheduledAt: occurrence.scheduledAt, startedAt: time, timezone: scheduleTimezone(eligible.config) };
      });
    },
  };
}
