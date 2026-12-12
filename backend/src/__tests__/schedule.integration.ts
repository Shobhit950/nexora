import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { eq, inArray } from 'drizzle-orm';
import app from '../app';
import { db } from '../config/db';
import type { ExecutionDetailsResponse, ExecutionHistoryListResponse } from '../db/execution-history.types';
import { scheduleOccurrences, users, workflowSchedules } from '../db/schema';
import { createScheduleRepository } from '../scheduling/schedule.repository';
import { runScheduledOccurrence } from '../scheduling/schedule-run.service';
import { createScheduler } from '../scheduling/scheduler';
import { signAccessToken } from '../services/access-token.service';
import { json, startTestServer } from './workflow-run.fixtures';

type Status = {
  scheduleId: string | null;
  enabled: boolean;
  state: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
};

const minuteMs = 60_000;
const position = { x: 0, y: 0 };
function graph(every: number) {
  return {
    nodes: [
      { id: 'start', type: 'scheduleTrigger', position, data: { mode: 'interval', every, unit: 'minutes' } },
      { id: 'map', type: 'mapping', position, data: { mappings: [{ source: 'scheduledAt', target: 'date' }] } },
    ],
    edges: [{ id: 'map', source: 'start', target: 'map' }],
  };
}

test('persists schedules and history across PostgreSQL claims, worker restarts, edits and deletion', { timeout: 30_000 }, async t => {
  const server = await startTestServer(app);
  const ownerId = randomUUID();
  const otherId = randomUUID();
  t.after(async () => {
    try {
      await server.close();
      await db.delete(users).where(inArray(users.id, [ownerId, otherId]));
    } finally {
      await db.$client.end();
    }
  });
  const existing = await db.select({ id: workflowSchedules.id }).from(workflowSchedules)
    .where(eq(workflowSchedules.enabled, true)).limit(1);
  assert.equal(existing.length, 0, 'Use a dedicated integration database without other enabled schedules.');
  await db.insert(users).values([ownerId, otherId].map(id => ({
    id, name: 'Schedule integration fixture', email: id + '@example.test', passwordHash: 'fixture',
  })));
  const owner = signAccessToken(ownerId);
  const other = signAccessToken(otherId);
  function request(path: string, method = 'GET', token = owner, body?: unknown) {
    return fetch(server.url + '/api' + path, { method, ...json(body, token) });
  }

  const created = await request('/workflows', 'POST', owner, { name: 'Scheduled report' });
  assert.equal(created.status, 201);
  const { id } = await created.json() as { id: string };
  const path = '/workflows/' + id;
  async function save(every: number, disableSchedule?: true) {
    const response = await request(path, 'PATCH', owner, { ...graph(every), disableSchedule });
    assert.equal(response.status, 200);
    return await response.json() as { updatedAt: string; status: string };
  }
  async function status() {
    const response = await request(path + '/schedule');
    assert.equal(response.status, 200);
    return await response.json() as Status;
  }
  async function enable(workflowVersion: string) {
    const response = await request(path + '/schedule', 'PUT', owner, { enabled: true, workflowVersion });
    assert.equal(response.status, 200);
    return await response.json() as Status;
  }
  const saved = await save(1);
  assert.equal(saved.status, 'draft');
  assert.equal((await status()).state, 'disabled');
  assert.deepEqual(await db.select().from(workflowSchedules).where(eq(workflowSchedules.workflowId, id)), []);
  const stolen = await request(path + '/schedule', 'PUT', other, { enabled: true, workflowVersion: saved.updatedAt });
  assert.equal(stolen.status, 404);
  assert.equal((await request(path + '/schedule', 'GET', other)).status, 404);
  const enabled = await enable(saved.updatedAt);
  assert.ok(enabled.enabled && enabled.nextRunAt && enabled.scheduleId);
  assert.deepEqual(await status(), enabled);
  assert.equal((await enable(saved.updatedAt)).nextRunAt, enabled.nextRunAt);
  assert.equal((await request(path + '/run', 'POST', owner, { input: { triggerType: 'schedule' } })).status, 422);

  let time = new Date(enabled.nextRunAt);
  const clock = async () => time;
  const first = createScheduleRepository({ now: clock });
  const second = createScheduleRepository({ now: clock });
  const [{ claims: left }, { claims: right }] = await Promise.all([first.claimDue(1), second.claimDue(1)]);
  const [claim, ...duplicates] = [...left, ...right];
  assert.ok(claim);
  assert.equal(duplicates.length, 0);
  const [a, b] = await Promise.all([first.begin(claim), second.begin(claim)]);
  assert.ok(Boolean(a) !== Boolean(b), 'Only one caller admits the occurrence');
  const executionId = await runScheduledOccurrence(claim, (a ?? b)!);
  const refreshed = await request('/executions?workflowId=' + id);
  const history = await refreshed.json() as ExecutionHistoryListResponse;
  assert.deepEqual(history.items.map(item => [item.id, item.source, item.status]), [[executionId, 'schedule', 'success']]);
  const details = await (await request('/executions/' + executionId)).json() as ExecutionDetailsResponse;
  assert.deepEqual(details.steps.map(step => step.nodeType), ['scheduleTrigger', 'mapping']);
  assert.equal(details.input.redacted, true);
  assert.equal((await request('/executions/' + executionId, 'GET', other)).status, 404);
  assert.equal((await status()).lastRunAt, enabled.nextRunAt);
  const [finished] = await db.select().from(scheduleOccurrences).where(eq(scheduleOccurrences.id, claim.id));
  assert.ok(finished && finished.state === 'finished' && finished.executionId === executionId);
  const { id: _id, executionId: _executionId, ...identity } = finished;
  assert.deepEqual(await db.insert(scheduleOccurrences).values(identity).onConflictDoNothing().returning(), []);

  // A worker dies after admitting the next occurrence. A new worker skips it and any historical backlog.
  const following = new Date(time.getTime() + minuteMs);
  time = following;
  const [interrupted] = (await first.claimDue(1)).claims;
  assert.ok(interrupted && await first.begin(interrupted));
  time = new Date(time.getTime() + 5 * minuteMs + 10_000);
  const restarted = createScheduleRepository({ now: clock });
  await restarted.recoverExpired(10);
  assert.deepEqual((await restarted.claimDue(1)).claims, []);
  assert.equal(await restarted.begin(interrupted), undefined);
  const [abandoned] = await db.select().from(scheduleOccurrences).where(eq(scheduleOccurrences.id, interrupted.id));
  assert.equal(abandoned?.state, 'abandoned');
  const afterDowntime = await status();
  assert.equal(afterDowntime.nextRunAt, new Date(following.getTime() + 6 * minuteMs).toISOString());
  assert.equal(afterDowntime.lastRunAt, following.toISOString());

  // Run two independent coordinators at the next due time; only one reaches the workflow engine.
  time = new Date(afterDowntime.nextRunAt!);
  const workers = [restarted, second].map(repository => createScheduler({
    ...repository, pollMs: 15_000, batchSize: 2, concurrency: 1,
    async run(candidate) {
      const started = await repository.begin(candidate);
      if (started) await runScheduledOccurrence(candidate, started);
    },
    onError(stage) { assert.fail(stage); },
  }));
  await Promise.all(workers.map(worker => worker.tick()));
  await Promise.all(workers.map(worker => worker.stop()));
  const recent = await (await request('/executions?workflowId=' + id)).json() as ExecutionHistoryListResponse;
  assert.equal(recent.pagination.total, 2);

  time = new Date((await status()).nextRunAt!);
  const [stale] = (await second.claimDue(1)).claims;
  assert.ok(stale);
  const edited = await save(2);
  assert.equal(edited.status, 'active');
  assert.equal(await second.begin(stale), undefined);
  const newCadence = await status();
  assert.ok(newCadence.nextRunAt && newCadence.nextRunAt !== new Date(time.getTime() + minuteMs).toISOString());
  assert.equal((await request(path + '/schedule', 'PUT', owner, { enabled: true, workflowVersion: saved.updatedAt })).status, 409);

  time = new Date(Date.parse(newCadence.nextRunAt) + 1000);
  const justStarted = createScheduleRepository({ now: clock });
  assert.deepEqual((await justStarted.claimDue(1)).claims, [], 'A new worker does not admit pre-start occurrences');
  const [pending] = (await second.claimDue(1)).claims;
  assert.ok(pending);
  const disabled = await (await request(path + '/schedule', 'PUT', owner, { enabled: false })).json() as Status;
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.nextRunAt, null);
  assert.equal(await second.begin(pending), undefined);
  assert.deepEqual((await second.claimDue(1)).claims, []);
  await enable(edited.updatedAt);
  const savedAsDraft = await save(2, true);
  assert.equal(savedAsDraft.status, 'inactive');
  assert.equal((await status()).enabled, false);

  const reenabled = await enable(savedAsDraft.updatedAt);
  time = new Date(reenabled.nextRunAt!);
  const [running] = (await second.claimDue(1)).claims;
  assert.ok(running);
  const admitted = await second.begin(running);
  assert.ok(admitted);
  assert.equal((await request(path, 'DELETE')).status, 204);
  const completedAfterDeletion = await runScheduledOccurrence(running, admitted);
  assert.equal((await request(path + '/schedule')).status, 404);
  assert.deepEqual(await db.select().from(workflowSchedules).where(eq(workflowSchedules.workflowId, id)), []);
  assert.deepEqual(await db.select().from(scheduleOccurrences).where(eq(scheduleOccurrences.scheduleId, enabled.scheduleId)), []);
  for (const retainedId of [executionId, completedAfterDeletion]) {
    const retained = await (await request('/executions/' + retainedId)).json() as ExecutionDetailsResponse;
    assert.equal(retained.workflowId, null);
    assert.equal(retained.source, 'schedule');
  }
});
