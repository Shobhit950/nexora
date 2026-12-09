import { performance } from 'node:perf_hooks';
import { sql } from 'drizzle-orm';
import { db } from '../config/db';
import { leads, workflows } from '../db/schema';
import { SaveLeadError, type LeadWriter } from '../engine/executors/save-lead.executor';

export function workflowLeadWriter({ id: workflowId, userId }: { id: string; userId: string }): LeadWriter {
  return async (lead, signal, deadline) => {
    function remainingMs() {
      signal.throwIfAborted();
      const remaining = deadline === undefined ? 5_000 : deadline - performance.now();
      if (remaining <= 0) throw new SaveLeadError('Save Lead timed out.');
      return Math.max(1, Math.floor(remaining));
    }

    remainingMs();
    try {
      return await db.transaction(async tx => {
        await tx.execute(sql`select set_config('statement_timeout', ${String(remainingMs())}, true)`);
        remainingMs();

        // The composite foreign key also rejects an owner mismatch or a concurrent workflow deletion.
        const [workflow] = await tx.select({ id: workflows.id }).from(workflows)
          .where(sql`${workflows.id} = ${workflowId} and ${workflows.userId} = ${userId}`).for('key share');
        if (!workflow) throw new SaveLeadError('Save Lead requires an authorized workflow.');
        await tx.execute(sql`select set_config('statement_timeout', ${String(remainingMs())}, true)`);
        remainingMs();
        const [saved] = await tx.insert(leads).values({ ...lead, workflowId, userId }).returning({ id: leads.id });
        remainingMs();
        if (!saved) throw new SaveLeadError('Save Lead could not store the lead.');
        return saved.id;
      });
    } catch (error) {
      if (error instanceof SaveLeadError) throw error;
      throw new SaveLeadError('Save Lead could not store the lead.');
    }
  };
}
