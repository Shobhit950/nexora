import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { prepareExecutionHistory } from '../db/execution-history.mapper';
import { executeScheduledWorkflow, executeWorkflow } from '../engine/execution-engine';
import { validateExecutionGraph } from '../engine/graph-validator';
import { nextOccurrence } from '../scheduling/next-occurrence';
import { scheduleConfigSchema } from '../scheduling/schedule-config';
import { dueOccurrence, scheduleEdit, scheduleGraphEligibility } from '../scheduling/schedule-policy';
import type { ScheduleClaim } from '../scheduling/schedule.repository';
import { createScheduler } from '../scheduling/scheduler';
import type { ExecutionTransaction } from '../services/execution-history.service';

process.env.DATABASE_URL = 'postgresql://unused:unused@127.0.0.1:1/unused';
const { db } = require('../config/db') as typeof import('../config/db');
const { createScheduleRepository } = require('../scheduling/schedule.repository') as typeof import('../scheduling/schedule.repository');
const { setWorkflowSchedule } = require('../scheduling/schedule.service') as typeof import('../scheduling/schedule.service');

const interval = { mode: 'interval', every: 5, unit: 'minutes' } as const;
const schedule = { id: 'start', position: { x: 0, y: 0 }, type: 'scheduleTrigger', data: interval };
const onlySchedule = { nodes: [schedule], edges: [] };

function mockTransaction(t: TestContext, responses: unknown[]) {
  const calls: { method: string; args: unknown[] }[] = [];
  const builder: Record<string, unknown> = {
    // Drizzle query builders resolve only when the service awaits them.
    // oxlint-disable-next-line unicorn/no-thenable
    then(resolve: (value: unknown) => void) {
      assert.ok(responses.length > 0, 'Unexpected database query');
      resolve(responses.shift());
    },
  };
  const methods = ['select', 'from', 'where', 'for', 'innerJoin', 'orderBy', 'limit', 'insert', 'values',
    'onConflictDoNothing', 'onConflictDoUpdate', 'returning', 'update', 'set', 'execute'];
  for (const method of methods) {
    builder[method] = (...args: unknown[]) => {
      calls.push({ method, args });
      return builder;
    };
  }
  t.mock.method(db, 'transaction', async <T>(work: (tx: ExecutionTransaction) => Promise<T>) =>
    work(builder as unknown as ExecutionTransaction));
  t.after(() => assert.equal(responses.length, 0, 'Every mocked query should be exercised'));
  return calls;
}

const lifecycleTime = new Date('2026-12-11T09:00:00.000Z');
const workflowRecord = {
  id: randomUUID(), userId: randomUUID(), name: 'Test schedule', description: null, status: 'draft',
  updatedAt: lifecycleTime, createdAt: lifecycleTime, ...onlySchedule,
};
const scheduleRecord = {
  id: randomUUID(), workflowId: workflowRecord.id, userId: workflowRecord.userId, enabled: true,
  lastRunAt: null, nextRunAt: nextOccurrence(interval, lifecycleTime), revision: randomUUID(),
  updatedAt: lifecycleTime, createdAt: lifecycleTime,
};

test('activation uses the saved graph version, creates persistent state, and calculates the first occurrence', async t => {
  const calls = mockTransaction(t, [
    [{ id: workflowRecord.userId }], [workflowRecord], [], [{ count: 0 }], { rows: [{ now_ms: lifecycleTime.getTime() }] },
    [scheduleRecord], [],
  ]);
  const status = await setWorkflowSchedule(workflowRecord.userId, workflowRecord.id,
    { enabled: true, workflowVersion: lifecycleTime.toISOString() });
  assert.equal(status?.state, 'enabled');
  assert.equal(status?.workflowStatus, 'active');
  assert.equal(status?.nextRunAt?.toISOString(), '2026-12-11T09:05:00.000Z');
  const [values] = calls.find(call => call.method === 'values')?.args ?? [];
  assert.ok(typeof values === 'object' && values && 'userId' in values && 'workflowId' in values);
  assert.equal(values.userId, workflowRecord.userId);
  assert.equal(values.workflowId, workflowRecord.id);
});

test('deactivation clears the next occurrence and abandons claims without touching running work', async t => {
  const calls = mockTransaction(t, [
    [{ ...workflowRecord, status: 'active' }], [scheduleRecord], { rows: [{ now_ms: lifecycleTime.getTime() }] },
    [{ ...scheduleRecord, enabled: false, nextRunAt: null }], [], [],
  ]);
  const status = await setWorkflowSchedule(workflowRecord.userId, workflowRecord.id, { enabled: false });
  assert.equal(status?.state, 'disabled');
  assert.equal(status?.workflowStatus, 'inactive');
  assert.equal(status?.nextRunAt, null);
  assert.deepEqual(calls.find(call => call.method === 'set' && Object.hasOwn(call.args[0] as object, 'state'))?.args,
    [{ state: 'abandoned' }]);
});

test('the repository treats a unique occurrence conflict as consumed without dispatching it', async t => {
  const calls = mockTransaction(t, [
    [{ workflow: { ...workflowRecord, status: 'active' }, scheduleId: scheduleRecord.id }], [scheduleRecord], [], [],
  ]);
  const repository = createScheduleRepository({ now: async () => scheduleRecord.nextRunAt });
  assert.deepEqual(await repository.claimDue(1), { examined: 1, claims: [] });
  const conflict = calls.find(call => call.method === 'onConflictDoNothing');
  assert.ok(conflict);
  assert.equal((conflict.args[0] as { target: unknown[] }).target.length, 3);
  assert.deepEqual(calls.find(call => call.method === 'set')?.args, [{
    nextRunAt: new Date('2026-12-11T09:10:00.000Z'), updatedAt: scheduleRecord.nextRunAt,
  }]);
});

function expectNext(config: unknown, after: string, expected: string, anchor?: string) {
  assert.equal(nextOccurrence(config, new Date(after), anchor ? new Date(anchor) : undefined).toISOString(), expected);
}

test('calculates minute and hour intervals across midnight and new year, anchored to the recurrence', () => {
  expectNext(interval, '2028-02-28T23:58:15.500Z', '2028-02-29T00:03:15.500Z');
  expectNext({ ...interval, every: 2, unit: 'hours' }, '2028-12-31T23:00:00Z', '2029-01-01T01:00:00.000Z');
  expectNext(interval, '2028-05-04T09:12:00Z', '2028-05-04T09:15:00.000Z', '2028-05-04T09:00:00Z');
});

test('calculates daily and weekly wall times, midnight, leap day and the international date line', () => {
  expectNext({ mode: 'daily', time: '00:00', timezone: 'Asia/Kolkata' },
    '2028-02-28T18:30:00Z', '2028-02-29T18:30:00.000Z');
  expectNext({ mode: 'weekly', weekday: 'monday', time: '09:15', timezone: 'Asia/Kathmandu' },
    '2028-12-31T23:00:00Z', '2029-01-01T03:30:00.000Z');
  expectNext({ mode: 'daily', time: '09:00', timezone: 'Pacific/Kiritimati' },
    '2028-12-31T18:00:00Z', '2028-12-31T19:00:00.000Z');
});

test('skips local times in DST gaps and chooses only the first instant in a fold', () => {
  const newYork = { mode: 'daily', time: '02:30', timezone: 'America/New_York' };
  expectNext(newYork, '2026-03-08T00:00:00Z', '2026-03-09T06:30:00.000Z');
  expectNext({ ...newYork, mode: 'weekly', weekday: 'sunday' }, '2026-03-08T00:00:00Z', '2026-03-15T06:30:00.000Z');
  expectNext({ ...newYork, time: '01:30' }, '2026-11-01T00:00:00Z', '2026-11-01T05:30:00.000Z');
  expectNext({ ...newYork, time: '01:30' }, '2026-11-01T05:30:00Z', '2026-11-02T06:30:00.000Z');
  expectNext({ mode: 'daily', time: '02:15', timezone: 'Australia/Lord_Howe' },
    '2026-10-03T12:00:00Z', '2026-10-04T15:15:00.000Z');
  expectNext({ mode: 'daily', time: '09:00', timezone: 'Pacific/Apia' },
    '2011-12-29T20:00:00Z', '2011-12-30T19:00:00.000Z');
});

test('rejects executable fields, unsupported modes, offsets, invalid calendar settings and interval bounds', () => {
  for (const config of [
    { ...interval, every: 0 }, { ...interval, every: 1.5 }, { ...interval, every: '5' }, { ...interval, every: 1441 },
    { ...interval, every: 169, unit: 'hours' }, { ...interval, unit: 'seconds' }, { ...interval, expression: 'Date.now()' },
    { mode: 'cron', expression: '* * * * *' }, { mode: 'daily', time: '24:00', timezone: 'UTC' },
    { mode: 'daily', time: '08:60', timezone: 'UTC' }, { mode: 'daily', time: '9:00', timezone: 'UTC' },
    { mode: 'daily', time: '09:00', timezone: '+05:30' }, { mode: 'daily', time: '09:00', timezone: 'Unknown/City' },
    { mode: 'daily', time: '09:00', timezone: 'PST' },
    { mode: 'weekly', time: '09:00', timezone: 'UTC', weekday: 'Funday' },
  ]) {
    assert.equal(scheduleConfigSchema.safeParse(config).success, false, JSON.stringify(config));
    assert.throws(() => nextOccurrence(config, new Date()));
  }
  assert.throws(() => nextOccurrence(interval, new Date(NaN)), RangeError);
});

test('advances old occurrences straight to the future while admitting a recent due occurrence', () => {
  const due = new Date('2026-12-11T09:00:00Z');
  const previous = dueOccurrence(interval, due, new Date('2026-12-12T09:52:00Z'));
  assert.equal(previous.claim, false);
  assert.equal(previous.nextRunAt.toISOString(), '2026-12-12T09:55:00.000Z');
  const recent = dueOccurrence(interval, due, new Date('2026-12-11T09:00:59Z'));
  assert.equal(recent.claim, true);
  assert.equal(recent.nextRunAt.toISOString(), '2026-12-11T09:05:00.000Z');
  assert.equal(dueOccurrence(interval, due, new Date('2026-12-11T09:01:00Z')).claim, false);
});

test('validates eligibility, disables explicitly, resets edited cadence and preserves cadence for other graph edits', () => {
  const now = new Date('2026-12-11T09:00:00Z');
  const active = { nextRunAt: nextOccurrence(interval, now) };
  assert.deepEqual(scheduleGraphEligibility(onlySchedule, false), { state: 'ready', config: interval });
  assert.equal(scheduleGraphEligibility({ nodes: [], edges: [] }, false).state, 'unconfigured');
  assert.equal(scheduleEdit(onlySchedule, onlySchedule, active, true, false, now).kind, 'disable');
  assert.equal(scheduleEdit(onlySchedule, { nodes: [], edges: [] }, active, false, false, now).kind, 'remove');
  assert.equal(scheduleEdit(onlySchedule, onlySchedule, active, false, false, now).kind, 'unchanged');
  const moved = { nodes: [{ ...schedule, position: { x: 100, y: 20 } }], edges: [] };
  assert.deepEqual(scheduleEdit(onlySchedule, moved, active, false, false, now),
    { kind: 'revise', nextRunAt: active.nextRunAt });
  const edited = { nodes: [{ ...schedule, data: { ...interval, every: 1 } }], edges: [] };
  assert.deepEqual(scheduleEdit(onlySchedule, edited, active, false, false, now),
    { kind: 'revise', nextRunAt: new Date('2026-12-11T09:01:00Z') });
  const replacement = { nodes: [{ ...schedule, id: 'new-trigger' }], edges: [] };
  assert.equal(scheduleEdit(onlySchedule, replacement, active, false, false, now).kind, 'disable');
  const http = { ...schedule, id: 'http', type: 'httpRequest', data: { method: 'GET', url: 'https://example.com/' } };
  const withHttp = { nodes: [schedule, http], edges: [{ id: 'link', source: schedule.id, target: 'http' }] };
  assert.equal(scheduleGraphEligibility(withHttp, false).state, 'invalid');
  assert.equal(scheduleGraphEligibility(withHttp, true).state, 'ready');
  assert.equal(scheduleEdit(onlySchedule, withHttp, active, false, false, now).kind, 'disable');
});

test('rejects mixed triggers, disconnected actions and alternate entry points', async () => {
  for (const type of ['manualTrigger', 'webhookTrigger', 'scheduleTrigger']) {
    const extra = { ...schedule, id: 'extra', type, data: type === 'scheduleTrigger' ? interval : {} };
    assert.equal(validateExecutionGraph({ nodes: [schedule, extra], edges: [] }, false, 'scheduleTrigger').valid, false);
  }
  const disconnected = { ...schedule, id: 'delay', type: 'delay', data: { durationMs: 1 } };
  assert.equal(validateExecutionGraph({ nodes: [schedule, disconnected], edges: [] }, false, 'scheduleTrigger').valid, false);
  const report = await executeWorkflow(onlySchedule);
  assert.ok(report.status === 'failed' && report.error.code === 'INVALID_GRAPH');
  assert.equal(validateExecutionGraph(onlySchedule, false, 'webhookTrigger').valid, false);
});

test('uses schedule input through Mapping, Condition, Transform and a mocked Slack provider', async () => {
  const node = (id: string, type: string, data: unknown) => ({ id, type, data, position: { x: 0, y: 0 } });
  const edge = (source: string, target: string, sourceHandle?: string) => ({ id: target, source, target, sourceHandle });
  const graph = {
    nodes: [
      schedule, node('map', 'mapping', { mappings: [{ source: 'timezone', target: 'text' }] }),
      node('condition', 'condition', { field: 'triggerType', operator: 'equals', value: 'schedule' }),
      node('format', 'transform', { operation: 'lowercase' }),
      node('slack', 'sendSlack', { text: 'Scheduled in {{text}}' }),
      node('skipped', 'delay', { durationMs: 1 }),
    ],
    edges: [edge('start', 'map'), edge('map', 'condition'), edge('condition', 'format', 'true'),
      edge('condition', 'skipped', 'false'), edge('format', 'slack')],
  };
  const input = {
    triggerType: 'schedule' as const, scheduleId: randomUUID(), occurrenceId: randomUUID(), timezone: 'UTC',
    scheduledAt: '2026-12-11T09:05:00.000Z', startedAt: '2026-12-11T09:05:01.000Z',
  };
  const delivered: string[] = [];
  const result = await executeScheduledWorkflow(graph, input, { sendSlack: async message => { delivered.push(message); } });
  assert.equal(result.status, 'success');
  assert.deepEqual(result.nodes.map(step => step.nodeId), ['start', 'map', 'condition', 'format', 'slack']);
  const start = result.nodes[0];
  assert.ok(start?.status === 'success');
  assert.deepEqual(start.output, input);
  assert.deepEqual(delivered, ['Scheduled in utc']);
  const history = prepareExecutionHistory(randomUUID(), input, {
    ...result, source: 'schedule', workflowId: randomUUID(), workflowName: 'Schedule test',
  });
  assert.equal(history.execution.source, 'schedule');
  assert.deepEqual(history.execution.input, { type: 'object', redacted: true });
  assert.equal(history.steps[2]?.conditionResult, true);
});

const job = (id: number): ScheduleClaim => ({ id: String(id), workflowId: String(id), scheduleId: String(id) });

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

test('caps each poll and concurrency and coalesces concurrent ticks', async () => {
  const pending = gate();
  const limits: number[] = [];
  let active = 0;
  let maximum = 0;
  let id = 0;
  let recoveries = 0;
  const worker = createScheduler({
    pollMs: 15_000, batchSize: 5, concurrency: 2,
    async recoverExpired(limit) { assert.equal(limit, 5); recoveries++; },
    async claimDue(limit) {
      limits.push(limit);
      return { examined: limit, claims: Array.from({ length: limit }, () => job(++id)) };
    },
    async run() {
      maximum = Math.max(maximum, ++active);
      await pending.promise;
      active--;
    },
    onError(stage) { assert.fail(stage); },
  });
  worker.start();
  const first = worker.tick();
  assert.equal(worker.tick(), first);
  await nextTurn();
  assert.equal(active, 2);
  pending.release();
  await first;
  assert.deepEqual(limits, [2, 2, 1]);
  assert.equal(maximum, 2);
  assert.equal(recoveries, 1);
  await worker.stop();
  await worker.tick();
  assert.equal(recoveries, 1);
});

test('drains an admitted run on shutdown, skips a fresh poll and leaves undispatched claims for recovery', async () => {
  for (const stopDuringClaim of [false, true]) {
    const pending = gate();
    let ran = 0;
    const worker = createScheduler({
      pollMs: 15_000, batchSize: 2, concurrency: 1,
      async recoverExpired() {},
      async claimDue() {
        if (stopDuringClaim) await pending.promise;
        return { examined: 1, claims: [job(1)] };
      },
      async run() { ran++; await pending.promise; },
      onError(stage) { assert.fail(stage); },
    });
    void worker.tick();
    await nextTurn();
    let stopped = false;
    const stopping = worker.stop().then(() => { stopped = true; });
    await nextTurn();
    assert.equal(stopped, false);
    pending.release();
    await stopping;
    await worker.tick();
    assert.equal(ran, stopDuringClaim ? 0 : 1);
  }
});

test('contains polling and execution errors and does not retry a claimed occurrence', async () => {
  let attempt = 0;
  const errors: string[] = [];
  const runIds: string[] = [];
  const worker = createScheduler({
    pollMs: 15_000, batchSize: 4, concurrency: 2,
    async recoverExpired() { if (++attempt === 1) throw new Error('database offline'); },
    async claimDue() {
      return attempt === 2 ? { examined: 1, claims: [job(1)] } : { examined: 0, claims: [] };
    },
    async run({ id }) { runIds.push(id); throw new Error('provider unavailable'); },
    onError(stage) { errors.push(stage); },
  });
  for (let tick = 0; tick < 3; tick++) await worker.tick();
  assert.deepEqual(errors, ['poll', 'execution']);
  assert.deepEqual(runIds, ['1']);
  await worker.stop();
});
