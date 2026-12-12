import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { EventEmitter, once } from 'node:events';
import { Agent as HttpsAgent } from 'node:https';
import { performance } from 'node:perf_hooks';
import { Duplex } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { and, eq, inArray } from 'drizzle-orm';
import app from '../app';
import { db } from '../config/db';
import { frontendOrigin, isProduction } from '../config/env';
import * as historyMapper from '../db/execution-history.mapper';
import type { ExecutionAnalyticsResponse, ExecutionDetailsResponse, ExecutionHistoryListResponse } from '../db/execution-history.types';
import { executions, leads, users, workflows } from '../db/schema';
import type { WorkflowConfiguration } from '../db/workflow.types';
import * as delayExecutor from '../engine/executors/delay.executor';
import type { WorkflowRunReport } from '../services/workflow-run.service';
import { workflowLeadWriter } from '../services/lead.service';
import { mockResend, salesNotificationGraph, salesRecipient } from './email.fixtures';
import { executionGraph, httpExecutionGraph, json, startTestServer } from './workflow-run.fixtures';

function refreshCookie(response: Response) {
  const entry = response.headers.getSetCookie().find(cookie => cookie.startsWith('nexora_refresh='));
  const cookie = entry?.split(';', 1)[0];
  assert.ok(cookie && cookie.length > 'nexora_refresh='.length, 'Expected a session refresh cookie');
  return cookie;
}

test('persists owner-scoped execution history in PostgreSQL alongside workflow CRUD and auth', {
  timeout: 40_000,
}, async t => {
  const server = await startTestServer(app);
  let serverClosed = false;
  const testId = randomUUID();
  const emails = [`run-owner-${testId}@example.test`, `run-other-${testId}@example.test`] as const;
  t.after(async () => {
    try {
      if (!serverClosed) await server.close();
      await db.delete(users).where(inArray(users.email, [...emails]));
    } finally {
      await db.$client.end();
    }
  });

  const api = (path: string, init?: RequestInit) => fetch(`${server.url}/api${path}`, init);
  assert.equal((await api('/db-health')).status, 200, 'Integration tests require the local migrated PostgreSQL database');

  await t.test('enforces the browser auth origin and bounds credential request bodies', async () => {
    const untrusted = 'https://untrusted.example.test';
    for (const action of ['signup', 'login', 'refresh', 'logout']) {
      const blocked = await api('/auth/' + action, { method: 'POST', headers: { Origin: untrusted } });
      assert.equal(blocked.status, 403);
      assert.equal(blocked.headers.get('access-control-allow-origin'), null);
      assert.equal(blocked.headers.get('cache-control'), 'no-store');
    }
    if (frontendOrigin) {
      const allowed = await api('/auth/login', {
        method: 'OPTIONS', headers: { Origin: frontendOrigin, 'Access-Control-Request-Method': 'POST' },
      });
      assert.equal(allowed.status, 204);
      assert.equal(allowed.headers.get('access-control-allow-origin'), frontendOrigin);
      assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');
    }
    const invalid = await api('/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{invalid-auth-fixture',
    });
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: 'Invalid authentication request' });
    const oversized = await api('/auth/login', { method: 'POST', ...json({ oversized: 'x'.repeat(16_384) }) });
    assert.equal(oversized.status, 413);
  });

  async function createUser(email: string) {
    const credentials = { email, password: randomUUID() };
    const signup = await api('/auth/signup', { method: 'POST', ...json({ ...credentials, name: 'Execution API test' }) });
    assert.equal(signup.status, 201);
    const user = await signup.json() as { id: string; email: string };
    assert.equal(user.email, email);

    const login = await api('/auth/login', { method: 'POST', ...json(credentials) });
    assert.equal(login.status, 200);
    const sessionCookie = login.headers.getSetCookie()[0] ?? '';
    assert.match(sessionCookie, /; Path=\/api\/auth;/i);
    assert.match(sessionCookie, /; HttpOnly(?:;|$)/i);
    assert.match(sessionCookie, /; SameSite=Lax(?:;|$)/i);
    assert.equal(/; Secure(?:;|$)/i.test(sessionCookie), isProduction);
    const session = await login.json() as { id: string; accessToken: string };
    assert.equal(session.id, user.id);
    assert.ok(session.accessToken);
    return { id: user.id, token: session.accessToken, cookie: refreshCookie(login) };
  }

  const owner = await createUser(emails[0]);
  const other = await createUser(emails[1]);
  const auth = { Authorization: `Bearer ${owner.token}` };
  const otherAuth = { Authorization: `Bearer ${other.token}` };
  async function history(query = '', headers = auth): Promise<ExecutionHistoryListResponse> {
    const response = await api(`/executions${query}`, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return await response.json() as ExecutionHistoryListResponse;
  }
  async function details(id: string): Promise<ExecutionDetailsResponse> {
    const response = await api(`/executions/${id}`, { headers: auth });
    assert.equal(response.status, 200);
    return await response.json() as ExecutionDetailsResponse;
  }

  assert.equal((await api('/executions')).status, 401);
  assert.equal((await api(`/executions/${randomUUID()}`, { headers: { Authorization: 'Bearer invalid' } })).status, 401);
  for (const suffix of ['/bad-uuid', '?workflowId=bad-uuid', '?status=pending', '?page=0', '?page=10001',
    '?limit=101', '?page=1&page=2', '?limit=1.5', '?userId=ignored']) {
    assert.equal((await api(`/executions${suffix}`, { headers: auth })).status, 400, suffix);
  }
  assert.deepEqual(await history(), { items: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } });

  const me = await api('/auth/me', { headers: auth });
  assert.equal(me.status, 200);
  assert.equal((await me.json() as { id: string }).id, owner.id);

  const created = await api('/workflows', { method: 'POST', ...json({ name: 'Run integration test' }, owner.token) });
  assert.equal(created.status, 201);
  const workflow = await created.json() as { id: string; status: string };
  assert.equal(workflow.status, 'draft');
  const path = `/workflows/${workflow.id}`;
  const input = { text: 'hello nexora', labels: ['postgresql'], credential: 'test-only-sensitive-value' };

  const empty = await api(`${path}/run`, { method: 'POST', ...json({ input }, owner.token) });
  assert.equal(empty.status, 422);
  const invalid = await empty.json() as WorkflowRunReport;
  assert.ok(invalid.status === 'failed' && invalid.error.code === 'INVALID_GRAPH');
  assert.equal(invalid.executionId, undefined);
  assert.equal((await history()).pagination.total, 0);

  const graph = executionGraph();
  const updated = await api(path, { method: 'PATCH', ...json(graph, owner.token) });
  assert.equal(updated.status, 200);
  const saved: unknown = await updated.json();
  const list = await api('/workflows?status=draft', { headers: auth });
  assert.equal(list.status, 200);
  assert.deepEqual((await list.json() as { items: { id: string }[] }).items.map(item => item.id), [workflow.id]);

  const run = await api(`${path}/run`, { method: 'POST', ...json({ input }, owner.token) });
  assert.equal(run.status, 200);
  const report = await run.json() as WorkflowRunReport;
  assert.equal(report.workflowId, workflow.id);
  assert.equal(report.workflowName, 'Run integration test');
  assert.equal(report.status, 'success');
  assert.deepEqual(report.output, { ...input, text: 'HELLO NEXORA' });
  assert.deepEqual(report.nodes.map(node => node.nodeId), ['start', 'uppercase', 'wait']);
  assert.ok(report.executionId);
  const firstExecutionId = report.executionId;
  const first = await details(firstExecutionId);
  const redacted = { redacted: true, type: 'object' };
  assert.equal(first.id, firstExecutionId);
  assert.equal(first.workflowId, workflow.id);
  assert.equal(first.workflowNameSnapshot, report.workflowName);
  assert.equal(first.status, 'success');
  assert.deepEqual(first.input, redacted);
  assert.deepEqual(first.output, redacted);
  assert.equal(first.errorCode, null);
  assert.equal(first.errorMessage, null);
  assert.equal(first.startedAt, report.startedAt);
  assert.equal(first.finishedAt, report.finishedAt);
  assert.equal(first.durationMs, report.durationMs);
  assert.deepEqual(first.steps.map(step => [step.stepOrder, step.nodeId, step.status]), [
    [0, 'start', 'success'], [1, 'uppercase', 'success'], [2, 'wait', 'success'],
  ]);
  for (const [index, step] of first.steps.entries()) {
    assert.deepEqual(step.input, redacted);
    assert.deepEqual(step.output, redacted);
    assert.equal(step.startedAt, report.nodes[index]?.startedAt);
    assert.equal(step.finishedAt, report.nodes[index]?.finishedAt);
    assert.equal(step.durationMs, report.nodes[index]?.durationMs);
  }
  assert.doesNotMatch(JSON.stringify(first), /test-only-sensitive-value|hello nexora|HELLO NEXORA|userId|executionId/);
  assert.equal((await history()).pagination.total, 1);
  const get = await api(path, { headers: auth });
  assert.equal(get.status, 200);
  assert.deepEqual(await get.json(), saved);

  const forbidden = await api(`${path}/run`, { method: 'POST', ...json({ input }, other.token) });
  const absent = await api(`/workflows/${randomUUID()}/run`, { method: 'POST', ...json({ input }, owner.token) });
  assert.equal(forbidden.status, 404);
  assert.equal(absent.status, 404);
  assert.deepEqual(await forbidden.json(), await absent.json());

  const otherHistory = await api(`/executions/${firstExecutionId}`, { headers: otherAuth });
  const missingHistory = await api(`/executions/${randomUUID()}`, { headers: auth });
  assert.equal(otherHistory.status, 404);
  assert.equal(missingHistory.status, 404);
  assert.deepEqual(await otherHistory.json(), await missingHistory.json());
  assert.equal((await history('', otherAuth)).pagination.total, 0);
  assert.equal((await history(`?workflowId=${workflow.id}`, otherAuth)).pagination.total, 0);

  assert.equal((await api(path, { method: 'PATCH', ...json({ name: 'Renamed workflow' }, owner.token) })).status, 200);
  const secondRun = await api(`${path}/run`, { method: 'POST', ...json({ input }, owner.token) });
  assert.equal(secondRun.status, 200);
  const second = await secondRun.json() as WorkflowRunReport;
  assert.ok(second.executionId && second.executionId !== firstExecutionId);
  assert.equal((await details(second.executionId)).workflowNameSnapshot, 'Renamed workflow');
  assert.equal((await details(firstExecutionId)).workflowNameSnapshot, report.workflowName);

  const failedRun = await api(`${path}/run`, { method: 'POST', ...json({ input: { text: 42 } }, owner.token) });
  assert.equal(failedRun.status, 400);
  const failed = await failedRun.json() as WorkflowRunReport;
  assert.ok(failed.executionId);
  const failedHistory = await details(failed.executionId);
  assert.equal(failedHistory.status, 'failed');
  assert.equal(failedHistory.errorCode, 'INVALID_TRANSFORM_INPUT');
  assert.equal(failedHistory.errorMessage, 'Transform input must be an object with a string text field.');
  assert.equal(failedHistory.output, null);
  assert.deepEqual(failedHistory.steps.map(step => [step.status, step.errorCode]), [
    ['success', null], ['failed', 'INVALID_TRANSFORM_INPUT'],
  ]);

  const pageOne = await history(`?workflowId=${workflow.id}&status=success&page=1&limit=1`);
  const pageTwo = await history(`?workflowId=${workflow.id}&status=success&page=2&limit=1`);
  assert.deepEqual(pageOne.pagination, { page: 1, limit: 1, total: 2, totalPages: 2 });
  assert.deepEqual(pageTwo.pagination, { page: 2, limit: 1, total: 2, totalPages: 2 });
  assert.deepEqual(pageOne.items.map(item => item.id), [second.executionId]);
  assert.deepEqual(pageTwo.items.map(item => item.id), [firstExecutionId]);
  assert.deepEqual((await history('?status=failed')).items.map(item => item.id), [failed.executionId]);
  assert.deepEqual((await history(`?workflowId=${randomUUID()}`)).items, []);

  const prepare = historyMapper.prepareExecutionHistory;
  const prepareInvalidStep = t.mock.method(historyMapper, 'prepareExecutionHistory', (...args: Parameters<typeof prepare>) => {
    const prepared = prepare(...args);
    // Force the real PostgreSQL unique constraint to fail after the parent insert.
    return { ...prepared, steps: prepared.steps.map(step => ({ ...step, stepOrder: 0 })) };
  });
  const log = t.mock.method(console, 'error', () => {});
  try {
    const rejected = await api(`${path}/run`, { method: 'POST', ...json({ input }, owner.token) });
    assert.equal(rejected.status, 500);
    assert.deepEqual(await rejected.json(), { error: 'Unable to save execution history' });
  } finally {
    prepareInvalidStep.mock.restore();
    log.mock.restore();
  }
  assert.equal((await history()).pagination.total, 3);

  assert.equal((await api(path, { method: 'PATCH', ...json(executionGraph(60_000), owner.token) })).status, 200);
  const timedOut = await api(`${path}/run`, { method: 'POST', ...json({ input }, owner.token) });
  assert.equal(timedOut.status, 504);
  const timeoutReport = await timedOut.json() as WorkflowRunReport;
  assert.ok(timeoutReport.executionId && timeoutReport.status === 'cancelled' && timeoutReport.error.code === 'TIMEOUT');
  const timeoutHistory = await details(timeoutReport.executionId);
  assert.equal(timeoutHistory.status, 'cancelled');
  assert.equal(timeoutHistory.errorCode, 'TIMEOUT');
  assert.deepEqual(timeoutHistory.steps.map(step => step.status), ['success', 'success', 'cancelled']);

  const delay = delayExecutor.executeDelay;
  const delayEvents = new EventEmitter();
  const delayStarted = once(delayEvents, 'started', { signal: AbortSignal.timeout(5_000) });
  const observeDelay = t.mock.method(delayExecutor, 'executeDelay', (...args: Parameters<typeof delay>) => {
    delayEvents.emit('started');
    return delay(...args);
  });
  const client = new AbortController();
  try {
    const pending = api(`${path}/run`, { method: 'POST', ...json({ input }, owner.token), signal: client.signal });
    const disconnected = assert.rejects(pending, { name: 'AbortError' });
    await delayStarted;
    assert.equal((await api(path, { method: 'DELETE', headers: auth })).status, 204);
    client.abort();
    await disconnected;
  } finally {
    client.abort();
    observeDelay.mock.restore();
  }
  assert.equal((await api(path, { headers: auth })).status, 404);
  assert.deepEqual(await details(firstExecutionId), { ...first, workflowId: null });
  assert.equal((await history(`?workflowId=${workflow.id}`)).pagination.total, 0);
  let cancelled = (await history('?status=cancelled')).items.find(item => item.errorCode === 'ABORTED');
  for (let attempt = 0; !cancelled && attempt < 50; attempt++) {
    await pause(50);
    cancelled = (await history('?status=cancelled')).items.find(item => item.errorCode === 'ABORTED');
  }
  assert.ok(cancelled);
  assert.equal(cancelled.workflowId, null);
  assert.equal(cancelled.workflowNameSnapshot, 'Renamed workflow');
  assert.deepEqual((await details(cancelled.id)).steps.map(step => step.status), ['success', 'success', 'cancelled']);

  const refresh = await api('/auth/refresh', { method: 'POST', headers: { Cookie: owner.cookie } });
  assert.equal(refresh.status, 200);
  const rotatedCookie = refreshCookie(refresh);
  const { accessToken: refreshedToken } = await refresh.json() as { accessToken: string };
  assert.ok(refreshedToken);
  assert.equal((await api('/auth/me', { headers: { Authorization: `Bearer ${refreshedToken}` } })).status, 200);

  const storedRuns = await history();
  assert.equal(storedRuns.pagination.total, 5);
  await t.test('analytics aggregate exact rolling windows with UTC buckets, redaction, and owner isolation', async () => {
    const analyticsPath = '/executions/analytics';
    assert.equal((await api(analyticsPath)).status, 401);
    for (const query of ['?period=5d', '?period=7d&period=30d', '?userId=' + owner.id]) {
      assert.equal((await api(analyticsPath + query, { headers: auth })).status, 400);
    }

    async function analytics(query = '', headers = { Authorization: `Bearer ${refreshedToken}` }) {
      const response = await api(analyticsPath + query, { headers });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return await response.json() as ExecutionAnalyticsResponse;
    }

    const empty = await analytics('', otherAuth);
    assert.equal(empty.period, '7d');
    assert.deepEqual(empty.metrics, {
      total: 0, successful: 0, failed: 0, cancelled: 0, successRate: null, averageDurationMs: null,
    });
    assert.ok(empty.buckets.length >= 7 && empty.buckets.every(bucket => bucket.total === 0));

    const now = Date.now();
    const hour = 3_600_000;
    const fixture = (userId: string, ageHours: number, status: 'success' | 'failed' | 'cancelled', durationMs: number) => ({
      userId, status, durationMs,
      workflowNameSnapshot: 'Analytics integration fixture',
      startedAt: new Date(now - ageHours * hour),
      finishedAt: new Date(now - ageHours * hour + durationMs),
      input: { redacted: true, type: 'null' } as const,
      output: status === 'success' ? { redacted: true, type: 'null' } as const : null,
      errorCode: status === 'success' ? null : status === 'failed' ? 'NODE_EXECUTION_FAILED' as const : 'ABORTED' as const,
      errorMessage: status === 'success' ? null : 'Analytics integration fixture',
    });
    await db.insert(executions).values([
      fixture(owner.id, 6, 'success', 12),
      fixture(owner.id, 3 * 24, 'failed', 24),
      fixture(owner.id, 15 * 24, 'cancelled', 36),
      fixture(owner.id, 60 * 24, 'success', 48),
      fixture(owner.id, 100 * 24, 'success', 60),
      fixture(other.id, 1, 'success', 999),
    ]);

    const ownDurations = storedRuns.items.reduce((sum, run) => sum + run.durationMs, 0);
    const expected = [
      { period: '24h', hours: 24, successful: 3, failed: 1, cancelled: 2, fixtureDuration: 12 },
      { period: '7d', hours: 7 * 24, successful: 3, failed: 2, cancelled: 2, fixtureDuration: 36 },
      { period: '30d', hours: 30 * 24, successful: 3, failed: 2, cancelled: 3, fixtureDuration: 72 },
      { period: '90d', hours: 90 * 24, successful: 4, failed: 2, cancelled: 3, fixtureDuration: 120 },
    ] as const;
    for (const { period, hours, successful, failed, cancelled, fixtureDuration } of expected) {
      const result = await analytics('?period=' + period);
      const total = successful + failed + cancelled;
      const bucketSize = (period === '24h' ? 1 : 24) * hour;
      const from = Date.parse(result.from);
      const to = Date.parse(result.to);
      const firstBucket = Math.floor(from / bucketSize) * bucketSize;
      const lastBucket = Math.floor((to - 1) / bucketSize) * bucketSize;
      assert.equal(result.period, period);
      assert.equal(result.resolution, period === '24h' ? 'hour' : 'day');
      assert.equal(result.timezone, 'UTC');
      assert.equal(to - from, hours * hour);
      assert.deepEqual(result.metrics, {
        total, successful, failed, cancelled, successRate: successful / total,
        averageDurationMs: result.metrics.averageDurationMs,
      });
      assert.ok(result.metrics.averageDurationMs !== null);
      assert.ok(Math.abs(result.metrics.averageDurationMs - (ownDurations + fixtureDuration) / total) < 1e-9);
      assert.equal(result.buckets.length, 1 + (lastBucket - firstBucket) / bucketSize);
      assert.ok(result.buckets.some(bucket => bucket.total === 0));
      for (const [index, bucket] of result.buckets.entries()) {
        assert.equal(Date.parse(bucket.start), firstBucket + index * bucketSize);
        assert.equal(bucket.total, bucket.successful + bucket.failed + bucket.cancelled);
      }
      for (const key of ['total', 'successful', 'failed', 'cancelled'] as const) {
        assert.equal(result.buckets.reduce((sum, bucket) => sum + bucket[key], 0), result.metrics[key]);
      }
      assert.doesNotMatch(JSON.stringify(result), /Analytics integration fixture|test-only-sensitive-value|workflowNameSnapshot/);
    }
    assert.deepEqual((await analytics('?period=90d', otherAuth)).metrics, {
      total: 1, successful: 1, failed: 0, cancelled: 0, successRate: 1, averageDurationMs: 999,
    });
  });
  await t.test('saved HTTP workflows use the existing executor and persist only redacted history', async sub => {
    const apiPath = '/workflows';
    const createdHttp = await api(apiPath, { method: 'POST', ...json({ name: 'HTTP Request integration' }, owner.token) });
    assert.equal(createdHttp.status, 201);
    const { id: httpId } = await createdHttp.json() as { id: string };
    const httpPath = `${apiPath}/${httpId}`;
    const config = {
      method: 'POST', url: 'https://example.com/items', headers: { Accept: 'application/json' },
      requestBody: { title: 'Safe fixture' }, timeoutMs: 3000,
    };

    async function saveGraph(data: WorkflowConfiguration) {
      return api(httpPath, { method: 'PATCH', ...json(httpExecutionGraph(data), owner.token) });
    }
    assert.equal((await saveGraph({ ...config, method: 'DELETE' })).status, 400);
    assert.equal((await saveGraph({ ...config, url: config.url + '?page=1' })).status, 400);
    assert.equal((await saveGraph({ ...config, headers: { ...config.headers, Authorization: 'fixture' } })).status, 400);
    assert.equal((await saveGraph({ ...config, requestBody: { ...config.requestBody, password: 'fixture' } })).status, 400);
    const savedHttp = await saveGraph(config);
    assert.equal(savedHttp.status, 200);
    const persisted = await api(httpPath, { headers: auth });
    assert.equal(persisted.status, 200);
    const graph = await persisted.json() as { nodes: { id: string; data: unknown }[] };
    assert.deepEqual(graph.nodes.find(node => node.id === 'request')?.data, {
      ...config, headers: { accept: 'application/json' },
    });

    sub.mock.method(Resolver.prototype, 'resolve4', async () => ['93.184.216.34']);
    sub.mock.method(Resolver.prototype, 'resolve6', async () => {
      throw Object.assign(new Error('Fixture has no AAAA record'), { code: 'ENODATA' });
    });
    let status = 201;
    const payload = '{"id":1,"title":"Response fixture"}';
    const writes: Buffer[] = [];
    const transport = sub.mock.method(HttpsAgent.prototype, 'createConnection', () => {
      let responding = false;
      return new Duplex({
        read() {},
        write(chunk: Buffer, _encoding, done) {
          writes.push(chunk);
          if (!responding) {
            responding = true;
            setImmediate(() => {
              this.push(`HTTP/1.1 ${status} Fixture\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(payload)}\r\nSet-Cookie: fixture_cookie=value\r\nConnection: close\r\n\r\n${payload}`);
              this.push(null);
            });
          }
          done();
        },
      });
    });
    const request = (token?: string) => api(`${httpPath}/run`, { method: 'POST', ...json({ input: { text: 'preserve me' } }, token) });
    assert.equal((await request()).status, 401);
    assert.equal((await request(other.token)).status, 404);
    assert.equal(transport.mock.callCount(), 0);
    for (status of [201, 404]) {
      const response = await request(owner.token);
      assert.equal(response.status, 200);
      const result = await response.json() as WorkflowRunReport;
      assert.equal(result.status, 'success');
      assert.deepEqual(result.output, {
        text: 'PRESERVE ME',
        http: { status, ok: status === 201, headers: { 'content-type': 'application/json' }, body: JSON.parse(payload) },
      });
      assert.deepEqual(result.nodes[1]?.httpRequest, { method: 'POST', url: config.url });
      assert.ok(result.executionId);
      const historical = await details(result.executionId);
      assert.deepEqual(historical.steps.map(step => [step.nodeType, step.status, step.output]), [
        ['manualTrigger', 'success', { type: 'object', redacted: true }],
        ['httpRequest', 'success', { type: 'object', redacted: true }],
        ['transform', 'success', { type: 'object', redacted: true }],
      ]);
      assert.doesNotMatch(JSON.stringify(historical), /Response fixture|fixture_cookie|example\.com|preserve me/i);
      assert.equal((await api('/executions/' + result.executionId, { headers: otherAuth })).status, 404);
    }
    assert.match(Buffer.concat(writes).toString(), /POST \/items HTTP\/1\.1/);
    assert.match(Buffer.concat(writes).toString(), /"title":"Safe fixture"/);

    for (const url of ['http://127.0.0.1/api/health', 'http://192.168.1.1/', 'http://169.254.169.254/', 'http://[::1]/']) {
      assert.equal((await saveGraph({ ...config, url })).status, 400);
      // Verify execution-time enforcement even if a fixture is inserted outside the save API.
      await db.update(workflows).set(httpExecutionGraph({ ...config, url }))
        .where(and(eq(workflows.id, httpId), eq(workflows.userId, owner.id)));
      const blocked = await request(owner.token);
      assert.equal(blocked.status, 500);
      const result = await blocked.json() as WorkflowRunReport;
      assert.ok(result.executionId);
      assert.equal(result.status, 'failed');
      assert.deepEqual(result.nodes.map(node => node.status), ['success', 'failed']);
      assert.ok(result.status === 'failed' && result.error.message === 'The HTTP request destination is blocked.');
    }
    assert.equal(transport.mock.callCount(), 2);
  });
  await t.test('saves Mapping and Condition graphs and persists only the selected steps and boolean decision', async () => {
    const createdBranch = await api('/workflows', { method: 'POST', ...json({ name: 'Branch integration' }, owner.token) });
    assert.equal(createdBranch.status, 201);
    const { id } = await createdBranch.json() as { id: string };
    const branchPath = `/workflows/${id}`;
    const position = { x: 0, y: 0 };
    const graph = {
      nodes: [
        { id: 'start', type: 'manualTrigger', position, data: {} },
        { id: 'project', type: 'mapping', position, data: { mappings: [{ source: 'record.label', target: 'text' }], output: 'replace' } },
        { id: 'decide', type: 'condition', position, data: { field: 'text', operator: 'equals', value: 'match' } },
        { id: 'yes', type: 'transform', position, data: { operation: 'uppercase' } },
        { id: 'no', type: 'delay', position, data: { durationMs: 1 } },
      ],
      edges: [
        { id: 'project-input', source: 'start', target: 'project' },
        { id: 'evaluate', source: 'project', target: 'decide' },
        { id: 'true-branch', source: 'decide', target: 'yes', sourceHandle: 'true' },
        { id: 'false-branch', source: 'decide', target: 'no', sourceHandle: 'false' },
      ],
    };
    const savedGraph = await api(branchPath, { method: 'PATCH', ...json(graph, owner.token) });
    assert.equal(savedGraph.status, 200);
    const reloaded = await (await api(branchPath, { headers: auth })).json() as typeof graph;
    assert.deepEqual(reloaded.edges, graph.edges);
    for (const [label, selected, expected] of [['match', true, 'MATCH'], ['different', false, 'different']] as const) {
      const input = { record: { label, privateValue: 'branch-sensitive-fixture' } };
      const response = await api(`${branchPath}/run`, { method: 'POST', ...json({ input }, owner.token) });
      assert.equal(response.status, 200);
      const report = await response.json() as WorkflowRunReport;
      assert.ok(report.status === 'success' && report.executionId);
      assert.deepEqual(report.output, { text: expected });
      const branch = selected ? 'true' : 'false';
      const target = selected ? 'yes' : 'no';
      const decision = report.nodes[2];
      assert.equal(decision?.status, 'success');
      assert.deepEqual(decision.conditionDecision, {
        nodeId: 'decide', result: selected, branch, selectedEdge: { edgeId: `${branch}-branch`, targetNodeId: target },
      });
      const historical = await details(report.executionId);
      assert.deepEqual(historical.steps.map(step => [step.nodeId, step.conditionResult]), [
        ['start', null], ['project', null], ['decide', selected], [target, null],
      ]);
      for (const step of historical.steps) {
        assert.deepEqual(step.input, redacted);
        assert.deepEqual(step.output, redacted);
      }
      assert.doesNotMatch(JSON.stringify(historical), /branch-sensitive-fixture|record\.label|MATCH|different|selectedEdge/);
    }
  });
  await t.test('Save Lead stores sanitized values under the authenticated workflow owner', async () => {
    const created = await api('/workflows', { method: 'POST', ...json({ name: 'Lead intake' }, owner.token) });
    assert.equal(created.status, 201);
    const { id } = await created.json() as { id: string };
    const position = { x: 0, y: 0 };
    const config = { namePath: 'contact.name', emailPath: 'contact.email', budgetPath: 'amounts[0]' };
    const graph = {
      nodes: [
        { id: 'start', type: 'manualTrigger', position, data: {} },
        { id: 'lead', type: 'saveLead', position, data: config },
        { id: 'downstream', type: 'delay', position, data: { durationMs: 1 } },
      ],
      edges: [{ id: 'first', source: 'start', target: 'lead' }, { id: 'next', source: 'lead', target: 'downstream' }],
    };
    const path = '/workflows/' + id;
    assert.equal((await api(path, { method: 'PATCH', ...json(graph, owner.token) })).status, 200);
    const input = {
      contact: { name: '  Manual Lead Fixture  ', email: 'manual-lead@example.test' },
      amounts: [1234.56], userId: other.id, extra: 'manual-secret-marker',
    };
    const run = (token?: string, payload = input) => api(path + '/run', { method: 'POST', ...json({ input: payload }, token) });
    assert.equal((await run()).status, 401);
    assert.equal((await run(other.token)).status, 404);
    const rejected = await run(owner.token, { ...input, amounts: [-1] });
    assert.equal(rejected.status, 500);
    assert.deepEqual(await db.select().from(leads).where(eq(leads.workflowId, id)), []);
    const response = await run(owner.token);
    assert.equal(response.status, 200);
    const report = await response.json() as WorkflowRunReport;
    assert.ok(report.status === 'success' && report.executionId);
    const [lead, ...duplicates] = await db.select().from(leads).where(eq(leads.workflowId, id));
    assert.ok(lead);
    assert.deepEqual(duplicates, []);
    assert.deepEqual({ ...lead, id: undefined, createdAt: undefined }, {
      id: undefined, createdAt: undefined, workflowId: id, userId: owner.id,
      name: 'Manual Lead Fixture', email: 'manual-lead@example.test', budget: 1234.56,
    });
    const output = { ...input, saveLead: { id: lead.id, status: 'saved' } };
    assert.deepEqual(report.nodes.at(-1)?.input, output);
    assert.deepEqual(report.output, output);
    const history = await details(report.executionId);
    assert.deepEqual(history.steps[1]?.output, redacted);
    assert.doesNotMatch(JSON.stringify(history), /Manual Lead Fixture|manual-lead@example|1234\.56|manual-secret-marker/);
    assert.equal((await api('/executions/' + report.executionId, { headers: otherAuth })).status, 404);
    const values = { name: lead.name, email: lead.email, budget: lead.budget };
    await assert.rejects(workflowLeadWriter({ id, userId: other.id })(values, new AbortController().signal),
      { message: 'Save Lead requires an authorized workflow.' });
    await assert.rejects(db.insert(leads).values({ ...values, workflowId: id, userId: other.id }),
      (error: unknown) => error instanceof Error && (error.cause as { code?: string })?.code === '23503');
    await assert.rejects(workflowLeadWriter({ id, userId: owner.id })({ ...values, budget: -1 }, new AbortController().signal),
      { message: 'Save Lead could not store the lead.' });
    await db.transaction(async tx => {
      await tx.select({ id: workflows.id }).from(workflows).where(eq(workflows.id, id)).for('update');
      const deadline = performance.now() + 250;
      await assert.rejects(workflowLeadWriter({ id, userId: owner.id })(values, new AbortController().signal, deadline),
        /Save Lead (could not store the lead|timed out)\./);
    });
    assert.equal((await db.select().from(leads).where(eq(leads.workflowId, id))).length, 1);
    assert.equal((await api(path, { method: 'DELETE', headers: auth })).status, 204);
    assert.deepEqual(await db.select().from(leads).where(eq(leads.workflowId, id)), []);
  });
  await t.test('Send Email uses Save Lead output and keeps history owner-scoped and redacted', async sub => {
    const transport = mockResend(sub);
    const created = await api('/workflows', { method: 'POST', ...json({ name: 'Lead Email test' }, owner.token) });
    assert.equal(created.status, 201);
    const { id } = await created.json() as { id: string };
    const path = '/workflows/' + id;
    const position = { x: 0, y: 0 };
    const graph = {
      nodes: [
        { id: 'start', type: 'manualTrigger', position, data: {} },
        { id: 'lead', type: 'saveLead', position, data: { namePath: 'name', emailPath: 'email', budgetPath: 'budget' } },
        { id: 'send', type: 'sendEmail', position, data: {
          recipientPath: 'email', subject: 'Lead for {{name}}', text: 'Private body marker. Lead identifier {{saveLead.id}}',
        } },
      ],
      edges: [{ id: 'first', source: 'start', target: 'lead' }, { id: 'next', source: 'lead', target: 'send' }],
    };
    assert.equal((await api(path, { method: 'PATCH', ...json(graph, owner.token) })).status, 200);
    const input = { name: 'Manual Mail Fixture', email: 'delivered@resend.dev', budget: 72, ownerId: other.id };
    const run = (token?: string) => api(path + '/run', { method: 'POST', ...json({ input }, token) });
    assert.equal((await run()).status, 401);
    assert.equal((await run(other.token)).status, 404);
    assert.equal(transport.requests.length, 0);
    assert.deepEqual(await db.select().from(leads).where(eq(leads.workflowId, id)), []);

    const response = await run(owner.token);
    assert.equal(response.status, 200);
    const report = await response.json() as WorkflowRunReport;
    assert.ok(report.status === 'success' && report.executionId);
    const [lead] = await db.select().from(leads).where(eq(leads.workflowId, id));
    assert.ok(lead && lead.userId === owner.id);
    assert.deepEqual(report.output, { ...input, saveLead: { id: lead.id, status: 'saved' }, sendEmail: { status: 'accepted' } });
    assert.deepEqual(transport.requests[0]?.message, {
      from: 'sender@example.test', to: input.email, subject: 'Lead for Manual Mail Fixture',
      text: 'Private body marker. Lead identifier ' + lead.id,
    });
    const history = await details(report.executionId);
    assert.deepEqual(history.steps.map(({ nodeType, input, output }) => [nodeType, input, output]), [
      ['manualTrigger', redacted, redacted], ['saveLead', redacted, redacted], ['sendEmail', redacted, redacted],
    ]);
    assert.doesNotMatch(JSON.stringify(history), /delivered@resend|Manual Mail Fixture|Private body marker|mock-provider-id|re_fake_test_only/);
    assert.equal((await api('/executions/' + report.executionId, { headers: otherAuth })).status, 404);
    assert.equal((await run(owner.token)).status, 200);
    assert.equal(transport.requests.length, 2);
    assert.notEqual(transport.requests[0]?.key, transport.requests[1]?.key);
  });
  await t.test('manual runs notify sales only when the saved lead budget exceeds 50000', async sub => {
    const transport = mockResend(sub);
    const email = 'delivered@resend.dev';
    process.env.EMAIL_TEST_RECIPIENTS = `${email},${salesRecipient}`;
    const created = await api('/workflows', { method: 'POST', ...json({ name: 'Sales notification test' }, owner.token) });
    assert.equal(created.status, 201);
    const { id } = await created.json() as { id: string };
    const path = '/workflows/' + id;
    const graph = salesNotificationGraph('manualTrigger');
    const save = (body: unknown) => api(path, { method: 'PATCH', ...json(body, owner.token) });
    for (const recipientEmail of [undefined, 'malformed']) {
      const nodes = graph.nodes.map(node => node.id === 'sales' ? { ...node, data: { ...node.data, recipientEmail } } : node);
      const invalid = await save({ ...graph, nodes });
      assert.equal(invalid.status, 400);
      assert.deepEqual(await invalid.json(), { error: 'Invalid workflow request', fields: ['nodes.4.data.recipientEmail'] });
    }
    assert.equal((await save(graph)).status, 200);
    const reloaded = await api(path, { headers: auth });
    assert.equal(reloaded.status, 200);
    assert.deepEqual((await reloaded.json() as typeof graph).nodes, graph.nodes);

    for (const [budget, notify] of [[75_000, true], [30_000, false]] as const) {
      const sentBefore = transport.requests.length;
      const response = await api(path + '/run', { method: 'POST', ...json({ input: { name: 'Sales Fixture', email, budget } }, owner.token) });
      assert.equal(response.status, 200);
      const report = await response.json() as WorkflowRunReport;
      assert.ok(report.status === 'success' && report.executionId);
      const expectedSteps = ['start', 'lead', 'welcome', 'budget', ...(notify ? ['sales'] : [])];
      assert.deepEqual(report.nodes.map(node => node.nodeId), expectedSteps);
      const history = await details(report.executionId);
      assert.deepEqual(history.steps.map(step => step.nodeId), expectedSteps);
      assert.equal(history.steps.find(step => step.nodeId === 'budget')?.conditionResult, notify);
      assert.doesNotMatch(JSON.stringify(report), /sales@example\.test|mock-provider-id|re_fake_test_only/);
      assert.doesNotMatch(JSON.stringify(history), /sales@example\.test|delivered@resend|Sales Fixture|mock-provider-id|re_fake_test_only/);

      const [lead] = await db.select().from(leads).where(and(eq(leads.workflowId, id), eq(leads.budget, budget)));
      assert.ok(lead);
      const messages = [{ from: 'sender@example.test', to: email, subject: 'Welcome Sales Fixture', text: 'Lead ' + lead.id }];
      if (notify) messages.push({ from: 'sender@example.test', to: salesRecipient, subject: 'Large lead for Sales Fixture', text: 'Budget 75000' });
      assert.deepEqual(transport.requests.slice(sentBefore).map(request => request.message), messages);
    }
  });
  await t.test('AI generation returns an unsaved draft accepted by workflow CRUD', async sub => {
    const draft = { name: 'AI sales workflow', ...salesNotificationGraph('manualTrigger') };
    sub.mock.property(process, 'env', {
      ...process.env, AI_PROVIDER: 'openrouter', OPENROUTER_API_KEY: 'sk-or-v1-integration-test-only', OPENROUTER_MODEL: 'example/test-model',
    });
    const realFetch = globalThis.fetch;
    let providerCalls = 0;
    sub.mock.method(globalThis, 'fetch', async (resource: string | URL | Request, init?: RequestInit) => {
      const target = String(resource);
      if (target.startsWith(server.url + '/')) return realFetch(resource, init);
      assert.equal(target, 'https://openrouter.ai/api/v1/chat/completions');
      providerCalls++;
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ status: 'draft', workflow: draft }) } }] });
    });
    const generated = await api('/ai/workflows/generate', { method: 'POST', ...json({
      prompt: `Save a lead, send a welcome email, and notify ${salesRecipient} if the budget exceeds 50000.`,
    }, owner.token) });
    assert.equal(generated.status, 200);
    const { workflow } = await generated.json() as { workflow: typeof draft };
    assert.deepEqual(workflow, draft);
    assert.equal(providerCalls, 1);
    assert.deepEqual(await db.select().from(workflows).where(and(eq(workflows.userId, owner.id), eq(workflows.name, draft.name))), []);

    const created = await api('/workflows', { method: 'POST', ...json({ name: workflow.name }, owner.token) });
    assert.equal(created.status, 201);
    const { id } = await created.json() as { id: string };
    const saved = await api('/workflows/' + id, { method: 'PATCH', ...json(workflow, owner.token) });
    assert.equal(saved.status, 200);
    const { name, nodes, edges } = await saved.json() as typeof draft;
    assert.deepEqual({ name, nodes, edges }, draft);
  });
  assert.equal((await api('/auth/logout', { method: 'POST', headers: { Cookie: rotatedCookie } })).status, 200);
  assert.equal((await api('/auth/refresh', { method: 'POST', headers: { Cookie: rotatedCookie } })).status, 401);

  await server.close();
  serverClosed = true;
  const restarted = spawn(process.execPath, ['-e', `
    const app = require(process.argv[1]).default;
    const server = app.listen(0, '127.0.0.1', () => process.send(server.address().port));
  `, require.resolve('../app')], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  try {
    const [port] = await once(restarted, 'message', { signal: AbortSignal.timeout(5_000) }) as [number];
    const persisted = await fetch(`http://127.0.0.1:${port}/api/executions/${firstExecutionId}`, { headers: auth });
    assert.equal(persisted.status, 200);
    assert.deepEqual(await persisted.json(), { ...first, workflowId: null });
  } finally {
    if (restarted.exitCode === null && restarted.signalCode === null && restarted.pid) {
      const stopped = once(restarted, 'exit');
      restarted.kill();
      await stopped;
    }
  }
});
