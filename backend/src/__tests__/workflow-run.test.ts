import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { after, before, test, type TestContext } from 'node:test';
import type { WorkflowRunReport } from '../services/workflow-run.service';
import { executionGraph, httpExecutionGraph, json, startTestServer } from './workflow-run.fixtures';

// Load the real app and JWT middleware without connecting to PostgreSQL.
process.env.DATABASE_URL = 'postgresql://unused:unused@127.0.0.1:1/unused';
process.env.JWT_ACCESS_SECRET = 'test-only-signing-secret-for-the-workflow-run-suite';
process.env.REFRESH_TOKEN_DAYS = '7';
process.env.ENABLE_HTTP_REQUEST = 'true';
const { default: app } = require('../app') as typeof import('../app');
const { signAccessToken } = require('../services/access-token.service') as typeof import('../services/access-token.service');
const workflowService = require('../services/workflow.service') as typeof import('../services/workflow.service');
const historyService = require('../services/execution-history.service') as typeof import('../services/execution-history.service');
const analyticsService = require('../services/execution-analytics.service') as typeof import('../services/execution-analytics.service');
const schedules = require('../scheduling/schedule.service') as typeof import('../scheduling/schedule.service');

const ownerId = randomUUID();
const otherId = randomUUID();
const id = randomUUID();
const executionId = randomUUID();
const ownerToken = signAccessToken(ownerId);
const now = new Date();
const draft = {
  id, userId: ownerId, name: 'Uppercase and wait', description: null, status: 'draft' as const,
  createdAt: now, updatedAt: now, ...executionGraph(),
};
let server: Awaited<ReturnType<typeof startTestServer>>;

before(async () => { server = await startTestServer(app); });
after(async () => { await server?.close(); });

function mockWorkflowRun(t: TestContext, workflow = draft) {
  const lookup = t.mock.method(workflowService, 'getWorkflow', async (userId: string, workflowId: string) =>
    userId === workflow.userId && workflowId === workflow.id ? workflow : undefined);
  const save = t.mock.method(historyService, 'saveExecution', async () => executionId);
  return { lookup, save };
}

function run(workflowId: string, init: RequestInit) {
  return fetch(`${server.url}/api/workflows/${workflowId}/run`, { method: 'POST', ...init });
}

test('schedule endpoints authenticate before using owner-scoped services and reject request ownership fields', async t => {
  const status = {
    scheduleId: null, state: 'disabled' as const, enabled: false, activationEnabled: false, reason: null,
    timezone: 'UTC', nextRunAt: null, lastRunAt: null, workflowStatus: 'draft' as const,
  };
  const read = t.mock.method(schedules, 'getWorkflowSchedule', async (user: string) => user === ownerId ? status : undefined);
  const write = t.mock.method(schedules, 'setWorkflowSchedule', async (user: string) => user === ownerId ? status : undefined);
  const path = `${server.url}/api/workflows/${id}/schedule`;
  const request = (token?: string, body?: unknown) => body === undefined
    ? fetch(path, token ? { headers: { Authorization: 'Bearer ' + token } } : {})
    : fetch(path, { method: 'PUT', ...json(body, token) });
  assert.equal((await request()).status, 401);
  assert.equal((await request(undefined, { enabled: false })).status, 401);
  assert.equal((await request(ownerToken, { enabled: false, userId: otherId })).status, 400);
  assert.equal((await request(ownerToken, { enabled: true })).status, 400);
  const otherToken = signAccessToken(otherId);
  assert.equal((await request(otherToken)).status, 404);
  assert.equal((await request(otherToken, { enabled: false })).status, 404);
  const own = await request(ownerToken);
  assert.equal(own.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await own.json(), status);
  assert.equal((await request(ownerToken, { enabled: true, workflowVersion: now.toISOString() })).status, 200);
  assert.deepEqual(read.mock.calls.map(call => call.arguments), [[otherId, id], [ownerId, id]]);
  assert.deepEqual(write.mock.calls.map(call => call.arguments), [
    [otherId, id, { enabled: false }], [ownerId, id, { enabled: true, workflowVersion: now.toISOString() }],
  ]);
});

test('runs a saved draft in edge order and returns the transform and delay results', async t => {
  const { lookup, save } = mockWorkflowRun(t);
  const input = { text: 'hello nexora', metadata: { tags: ['demo', null], trial: true } };
  const response = await run(id, json({ input }, ownerToken));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(lookup.mock.calls.map(call => call.arguments), [[ownerId, id]]);

  const report = await response.json() as WorkflowRunReport;
  const expected = { ...input, text: 'HELLO NEXORA' };
  assert.equal(report.workflowId, id);
  assert.equal(report.executionId, executionId);
  assert.equal(report.workflowName, draft.name);
  assert.equal(report.status, 'success');
  assert.deepEqual(report.output, expected);
  assert.deepEqual(report.nodes.map(node => [node.nodeId, node.nodeType, node.status]), [
    ['start', 'manualTrigger', 'success'], ['uppercase', 'transform', 'success'], ['wait', 'delay', 'success'],
  ]);
  const [trigger, transform, wait] = report.nodes;
  assert.ok(trigger?.status === 'success' && transform?.status === 'success' && wait?.status === 'success');
  assert.deepEqual(trigger.output, input);
  assert.deepEqual(transform.input, input);
  assert.deepEqual(transform.output, expected);
  assert.deepEqual(wait.input, expected);
  assert.deepEqual(wait.output, expected);
  assert.ok(wait.durationMs >= 15);
  for (const timing of [report, ...report.nodes]) {
    assert.equal(new Date(timing.startedAt).toISOString(), timing.startedAt);
    assert.equal(new Date(timing.finishedAt).toISOString(), timing.finishedAt);
    assert.ok(Date.parse(timing.finishedAt) >= Date.parse(timing.startedAt));
    assert.ok(Number.isFinite(timing.durationMs) && timing.durationMs >= 0);
  }
  const { executionId: _executionId, ...engineReport } = report;
  assert.deepEqual(save.mock.calls.map(call => call.arguments), [[ownerId, input, engineReport]]);
});

test('rejects missing or invalid Bearer tokens before parsing the body or loading a workflow', async t => {
  const { lookup, save } = mockWorkflowRun(t);
  for (const token of [undefined, 'invalid-token']) {
    const response = await run(id, { ...json({}, token), body: '{' });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'Unauthorized' });
  }
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(save.mock.callCount(), 0);
});

test('accepts webhook graphs for saving and rejects manual execution and unsigned delivery', async t => {
  const nodes = [{ id: 'hook', type: 'webhookTrigger', position: { x: 0, y: 0 }, data: {} }];
  const workflow = { ...draft, nodes, edges: [] };
  const update = t.mock.method(workflowService, 'updateWorkflow', async () => workflow);
  const { save } = mockWorkflowRun(t, workflow);

  const patch = await fetch(`${server.url}/api/workflows/${id}`, { method: 'PATCH', ...json({ nodes }, ownerToken) });
  assert.equal(patch.status, 200);
  assert.equal(update.mock.callCount(), 1);

  const response = await run(id, json({ input: {} }, ownerToken));
  assert.equal(response.status, 422);
  const report = await response.json() as WorkflowRunReport;
  assert.ok(report.status === 'failed' && report.error.code === 'INVALID_GRAPH');
  assert.deepEqual(report.nodes, []);
  assert.equal(save.mock.callCount(), 0);

  const webhook = await fetch(`${server.url}/api/webhooks/hook`, { method: 'POST', ...json({}) });
  assert.equal(webhook.status, 401);
});

test('rejects an invalid workflow UUID before the database lookup', async t => {
  const { lookup } = mockWorkflowRun(t);
  const response = await run('invalid-uuid', json({ input: null }, ownerToken));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'Invalid workflow request', fields: ['id'] });
  assert.equal(lookup.mock.callCount(), 0);
});

test('returns the same 404 for missing workflows and workflows owned by another user', async t => {
  const { lookup } = mockWorkflowRun(t);
  const missingId = randomUUID();
  for (const [workflowId, token] of [[missingId, ownerToken], [id, signAccessToken(otherId)]] as const) {
    const response = await run(workflowId, json({ input: null }, token));
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'Workflow not found' });
  }
  assert.deepEqual(lookup.mock.calls.map(call => call.arguments), [[ownerId, missingId], [otherId, id]]);
});

test('rejects malformed, oversized, deeply nested and unexpected run payloads before lookup', async t => {
  const { lookup } = mockWorkflowRun(t);
  const nested: unknown = Array.from({ length: 25 }).reduce<unknown>(value => [value], 'nested');
  const cases: [RequestInit, number][] = [
    [json({}, ownerToken), 400],
    [json([{ input: null }], ownerToken), 400],
    [json({ input: {}, userId: otherId }, ownerToken), 400],
    [json({ input: {}, timeoutMs: 60_000 }, ownerToken), 400],
    [json({ input: {}, nodes: [], edges: [] }, ownerToken), 400],
    [json({ input: nested }, ownerToken), 400],
    [json({ input: 'x'.repeat(17 * 1024) }, ownerToken), 413],
    [{ ...json(null, ownerToken), body: '{' }, 400],
    [{ ...json(null, ownerToken), body: '{"input":{"nested":{"__proto__":{"unsafe":true}}}}' }, 400],
    [{ ...json(null, ownerToken), body: '{"input":{"number":1e999}}' }, 400],
    [{
      headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
      body: 'compressed',
    }, 415],
  ];
  for (const [request, status] of cases) {
    const response = await run(id, request);
    assert.equal(response.status, status);
    const payload = await response.json() as { error: unknown };
    assert.equal(typeof payload.error, 'string');
  }
  assert.equal(lookup.mock.callCount(), 0);
});

test('passes through safe JSON without a text field when the graph has no transform', async t => {
  const nodes = draft.nodes.filter(node => node.type === 'manualTrigger');
  mockWorkflowRun(t, { ...draft, nodes, edges: [] });
  for (const input of [null, true, 2, 'hello', ['hello', 2], { labels: ['demo'] }]) {
    const response = await run(id, json({ input }, ownerToken));
    assert.equal(response.status, 200);
    const report = await response.json() as WorkflowRunReport;
    assert.deepEqual(report.output, input);
  }
});

test('returns engine validation issues for an invalid saved graph without running any nodes', async t => {
  const { save } = mockWorkflowRun(t, { ...draft, edges: [] });
  const response = await run(id, json({ input: { text: 'hi' } }, ownerToken));
  assert.equal(response.status, 422);
  const report = await response.json() as WorkflowRunReport;
  assert.ok(report.status === 'failed' && report.error.code === 'INVALID_GRAPH');
  assert.equal(report.error.issues[0]?.code, 'DISCONNECTED');
  assert.deepEqual(report.nodes, []);
  assert.equal(report.output, null);
  assert.equal(report.executionId, undefined);
  assert.equal(save.mock.callCount(), 0);
});

test('reports a real transform node failure for missing or non-string text', async t => {
  mockWorkflowRun(t);
  for (const input of [{ text: 42 }, { metadata: true }, 'hello']) {
    const response = await run(id, json({ input }, ownerToken));
    assert.equal(response.status, 400);
    const report = await response.json() as WorkflowRunReport;
    assert.ok(report.status === 'failed' && report.error.code === 'INVALID_TRANSFORM_INPUT');
    assert.equal(report.output, null);
    assert.deepEqual(report.nodes.map(node => [node.nodeId, node.status]), [
      ['start', 'success'], ['uppercase', 'failed'],
    ]);
    const failed = report.nodes[1];
    assert.ok(failed?.status === 'failed');
    assert.deepEqual(failed.error, report.error);
  }
});

test('reports an unexpected node failure without exposing the executor exception', async t => {
  mockWorkflowRun(t);
  const transform = require('../engine/executors/transform.executor') as typeof import('../engine/executors/transform.executor');
  t.mock.method(transform, 'executeTransform', () => { throw new Error('private executor details'); });
  const response = await run(id, json({ input: { text: 'hi' } }, ownerToken));
  assert.equal(response.status, 500);
  const report = await response.json() as WorkflowRunReport;
  assert.ok(report.status === 'failed' && report.error.code === 'NODE_EXECUTION_FAILED');
  assert.deepEqual(report.nodes.map(node => node.status), ['success', 'failed']);
  assert.doesNotMatch(JSON.stringify(report), /private executor details|stack/);
});

test('cancels an unfinished delay at the server deadline and returns a partial report', { timeout: 12_000 }, async t => {
  mockWorkflowRun(t, { ...draft, ...executionGraph(60_000) });
  const response = await run(id, json({ input: { text: 'hi' } }, ownerToken));
  assert.equal(response.status, 504);
  const report = await response.json() as WorkflowRunReport;
  assert.ok(report.status === 'cancelled' && report.error.code === 'TIMEOUT');
  assert.equal(report.executionId, executionId);
  assert.equal(report.output, null);
  assert.deepEqual(report.nodes.map(node => [node.nodeId, node.status]), [
    ['start', 'success'], ['uppercase', 'success'], ['wait', 'cancelled'],
  ]);
});

test('aborts the engine when the HTTP client disconnects', { timeout: 8_000 }, async t => {
  const { save } = mockWorkflowRun(t, { ...draft, ...executionGraph(60_000) });
  const engine = require('../engine/execution-engine') as typeof import('../engine/execution-engine');
  const execute = engine.executeWorkflow;
  const events = new EventEmitter();
  const started = once(events, 'started');
  const saveStarted = once(events, 'save');
  save.mock.mockImplementation(async (_owner, _input, report) => {
    events.emit('save', report);
    return executionId;
  });
  t.mock.method(engine, 'executeWorkflow', async (...args: Parameters<typeof execute>) => {
    const result = execute(...args);
    events.emit('started');
    return result;
  });

  const client = new AbortController();
  const response = run(id, { ...json({ input: { text: 'hi' } }, ownerToken), signal: client.signal });
  const disconnected = assert.rejects(response, { name: 'AbortError' });
  await started;
  client.abort();
  await disconnected;
  const [report] = await saveStarted as [WorkflowRunReport];
  assert.ok(report.status === 'cancelled' && report.error.code === 'ABORTED');
});

test('returns a generic error if the database lookup throws', async t => {
  t.mock.method(workflowService, 'getWorkflow', async () => { throw new Error('private database details'); });
  t.mock.method(console, 'error', () => {});
  const response = await run(id, json({ input: null }, ownerToken));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'Unable to process workflow request' });
});

test('returns a safe error when execution history cannot be saved', async t => {
  const { save } = mockWorkflowRun(t);
  save.mock.mockImplementation(async () => { throw new Error('private database details'); });
  t.mock.method(console, 'error', () => {});
  const response = await run(id, json({ input: { text: 'hi' } }, ownerToken));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'Unable to save execution history' });
});

test('preserves the partial timeout report if saving it fails', async t => {
  const { save } = mockWorkflowRun(t);
  const engine = require('../engine/execution-engine') as typeof import('../engine/execution-engine');
  const partial = await engine.executeWorkflow(executionGraph(60_000), { text: 'hi' }, { timeoutMs: 100 });
  assert.ok(partial.status === 'cancelled' && partial.error.code === 'TIMEOUT');
  assert.ok(partial.nodes.length > 0);
  t.mock.method(engine, 'executeWorkflow', async () => partial);
  save.mock.mockImplementation(async () => { throw new Error('private database details'); });
  t.mock.method(console, 'error', () => {});
  const response = await run(id, json({ input: { text: 'hi' } }, ownerToken));
  assert.equal(response.status, 504);
  assert.deepEqual(await response.json(), {
    workflowId: id, workflowName: draft.name, ...partial, historyError: 'Unable to save execution history',
  });
});

test('returns a generic history error when PostgreSQL is unavailable', async t => {
  const rejectQuery = async () => { throw new Error('private database details'); };
  t.mock.method(historyService, 'listExecutions', rejectQuery);
  t.mock.method(historyService, 'getExecution', rejectQuery);
  const analytics = t.mock.method(analyticsService, 'getExecutionAnalytics', rejectQuery);
  t.mock.method(console, 'error', () => {});

  for (const path of ['/executions', `/executions/${executionId}`, '/executions/analytics']) {
    const response = await fetch(`${server.url}/api${path}`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'Unable to retrieve execution history' });
  }
  assert.deepEqual(analytics.mock.calls.map(call => call.arguments), [[ownerId, '7d']]);
});

test('HTTP run enablement comes from server configuration and still uses saved graph validation', async t => {
  const config = require('../config/env') as typeof import('../config/env');
  t.mock.property(config, 'enableHttpRequest', false);
  const { save } = mockWorkflowRun(t, { ...draft, ...httpExecutionGraph({ method: 'GET', url: 'https://example.com/items' }) });
  const forbidden = await run(id, json({ input: null, enableHttpRequest: true }, ownerToken));
  assert.equal(forbidden.status, 400);

  const disabled = await run(id, json({ input: null }, ownerToken));
  assert.equal(disabled.status, 422);
  const report = await disabled.json() as WorkflowRunReport;
  assert.deepEqual(report.nodes, []);
  assert.equal(save.mock.callCount(), 0);
});
