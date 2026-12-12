import { and, eq, inArray } from 'drizzle-orm';
import { enableHttpRequest } from '../config/env';
import { scheduleOccurrences } from '../db/schema';
import { executeScheduledWorkflow, type ScheduleExecutionInput } from '../engine/execution-engine';
import { workflowEmailSender } from '../services/email.service';
import { saveExecution } from '../services/execution-history.service';
import { workflowLeadWriter } from '../services/lead.service';
import { workflowSlackSender } from '../services/slack.service';
import { executionTimeoutMs } from '../services/workflow-run.service';
import type { ScheduleClaim, StartedOccurrence } from './schedule.repository';

export async function runScheduledOccurrence(claim: ScheduleClaim, started: StartedOccurrence) {
  const { workflow, scheduledAt, startedAt, timezone } = started;
  const input: ScheduleExecutionInput = {
    triggerType: 'schedule', scheduleId: claim.scheduleId, occurrenceId: claim.id, timezone,
    scheduledAt: scheduledAt.toISOString(), startedAt: startedAt.toISOString(),
  };
  const result = await executeScheduledWorkflow(workflow, input, {
    timeoutMs: executionTimeoutMs, enableHttpRequest,
    writeLead: workflowLeadWriter(workflow),
    sendSlack: workflowSlackSender(workflow.userId),
    sendEmail: workflowEmailSender({
      ownerId: workflow.userId, workflowId: workflow.id, executionId: claim.id, trigger: 'schedule',
    }),
  });
  return saveExecution(workflow.userId, input, {
    ...result, source: 'schedule', workflowId: workflow.id, workflowName: workflow.name,
  }, async (tx, executionId) => {
    // A late result can reconcile an expired claim. Recovery never redispatches it.
    await tx.update(scheduleOccurrences).set({ state: 'finished', executionId })
      .where(and(eq(scheduleOccurrences.id, claim.id), inArray(scheduleOccurrences.state, ['running', 'abandoned'])));
  });
}
