import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { eq, inArray } from 'drizzle-orm';
import app from '../app';
import { db } from '../config/db';
import * as mapper from '../db/execution-history.mapper';
import { leads, users, webhookDeliveries, webhookSigningKeys } from '../db/schema';
import { decryptWebhookSecret } from '../webhooks/webhook-encryption';
import { mockResend, salesNotificationGraph, salesRecipient } from './email.fixtures';
import { json, startTestServer } from './workflow-run.fixtures';

const position = { x: 0, y: 0 };
const graph = (durationMs: number) => ({
  nodes: [
    { id: 'hook', type: 'webhookTrigger', position, data: {} },
    { id: 'wait', type: 'delay', position, data: { durationMs } },
  ],
  edges: [{ id: 'path', source: 'hook', target: 'wait' }],
});

test('PostgreSQL webhook registration, signature verification, deduplication and history', { timeout: 30_000 }, async t => {
  const encryptionKey = randomBytes(32);
  const previous = process.env.WEBHOOK_ENCRYPTION_KEY;
  process.env.WEBHOOK_ENCRYPTION_KEY = encryptionKey.toString('base64');
  const server = await startTestServer(app);
  const ids: string[] = [];
  t.after(async () => {
    try {
      await server.close();
      if (ids.length) await db.delete(users).where(inArray(users.id, ids));
    } finally {
      if (previous === undefined) delete process.env.WEBHOOK_ENCRYPTION_KEY;
      else process.env.WEBHOOK_ENCRYPTION_KEY = previous;
      await db.$client.end();
    }
  });
  async function api(path: string, method = 'GET', body?: unknown, token?: string) {
    const init = body === undefined ? { headers: token ? { Authorization: 'Bearer ' + token } : {} } : json(body, token);
    return fetch(server.url + '/api' + path, { method, ...init });
  }
  async function createUser() {
    const credentials = { email: 'webhook-test-' + randomUUID() + '@example.test', password: randomUUID() };
    const signup = await api('/auth/signup', 'POST', { ...credentials, name: 'Webhook integration' });
    assert.equal(signup.status, 201);
    ids.push((await signup.json() as { id: string }).id);
    const login = await api('/auth/login', 'POST', credentials);
    assert.equal(login.status, 200);
    return (await login.json() as { accessToken: string }).accessToken;
  }
  const owner = await createUser();
  const other = await createUser();
  const workflow = await api('/workflows', 'POST', { name: 'Webhook workflow' }, owner);
  assert.equal(workflow.status, 201);
  const workflowId = (await workflow.json() as { id: string }).id;
  const workflowPath = '/workflows/' + workflowId;
  const collection = '/webhook-registrations';
  const policy = { workflowId, eventType: 'demo.received', fields: { message: 'string' }, maxBodyBytes: 256 };
  assert.equal((await api(collection, 'POST', policy)).status, 401);
  assert.equal((await api(collection, 'POST', policy, other)).status, 404);
  process.env.WEBHOOK_ENCRYPTION_KEY = 'invalid';
  assert.equal((await api(collection, 'POST', policy, owner)).status, 503);
  process.env.WEBHOOK_ENCRYPTION_KEY = encryptionKey.toString('base64');
  const created = await api(collection, 'POST', policy, owner);
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('cache-control'), 'no-store');
  type Secret = { keyId: string; signingSecret: string };
  const registration = await created.json() as Secret & { id: string; enabled: boolean; receiverPath: string };
  assert.equal(registration.enabled, false);
  assert.match(registration.signingSecret, /^nxwh_[\w-]{43}$/);
  const path = collection + '/' + registration.id;
  const enabled = (value: boolean) => api(path, 'PATCH', { enabled: value }, owner);
  assert.equal((await enabled(true)).status, 422);
  assert.equal((await api(path, 'GET', undefined, other)).status, 404);
  assert.equal((await api(path, 'PATCH', { enabled: true }, other)).status, 404);
  assert.equal((await api(path + '/keys', 'POST', {}, other)).status, 404);
  assert.equal((await api(path, 'DELETE', undefined, other)).status, 404);
  assert.deepEqual((await (await api(collection, 'GET', undefined, other)).json() as { items: unknown[] }).items, []);
  const [storedKey] = await db.select().from(webhookSigningKeys).where(eq(webhookSigningKeys.id, registration.keyId));
  assert.ok(storedKey && !storedKey.encryptedSecret.includes(registration.signingSecret));
  assert.equal(decryptWebhookSecret(storedKey.encryptedSecret, encryptionKey, registration.id, registration.keyId), registration.signingSecret);
  assert.throws(() => decryptWebhookSecret(storedKey.encryptedSecret, encryptionKey, randomUUID(), registration.keyId));
  assert.throws(() => decryptWebhookSecret(storedKey.encryptedSecret, randomBytes(32), registration.id, registration.keyId));
  const metadata = await (await api(path, 'GET', undefined, owner)).text();
  assert.ok(metadata.includes(registration.keyId) && !metadata.includes(registration.signingSecret) && !metadata.includes(storedKey.encryptedSecret));
  assert.equal((await api(workflowPath, 'PATCH', graph(80), owner)).status, 200);
  const reloaded = await (await api(workflowPath, 'GET', undefined, owner)).json() as ReturnType<typeof graph>;
  assert.deepEqual(reloaded.nodes, graph(80).nodes);
  assert.equal((await api(workflowPath + '/run', 'POST', { input: {} }, owner)).status, 422);

  const body = '{ "type": "demo.received", "data": { "message": "redacted fixture" } }\n';
  function signed(secret: Secret, raw = body, deliveryId = randomUUID(), timestamp = Math.floor(Date.now() / 1000)) {
    const prefix = ['nexora-webhook.v1', registration.id, secret.keyId, timestamp, deliveryId, ''].join('\n');
    const signature = createHmac('sha256', Buffer.from(secret.signingSecret.slice(5), 'base64url')).update(prefix).update(raw).digest('hex');
    return {
      'Content-Type': 'application/json', 'X-Nexora-Key-Id': secret.keyId, 'X-Nexora-Timestamp': String(timestamp),
      'X-Nexora-Delivery-Id': deliveryId, 'X-Nexora-Signature': 'v1=' + signature,
    };
  }
  const send = (headers: HeadersInit, raw = body, target = registration.receiverPath) =>
    fetch(server.url + target, { method: 'POST', headers, body: raw });
  assert.equal((await send(signed(registration))).status, 401);
  assert.equal((await enabled(true)).status, 200);
  const missing = await send({ 'Content-Type': 'application/json' });
  assert.equal(missing.status, 401);
  const incorrect = await send(signed(registration), body.trim());
  assert.equal(incorrect.status, 401);
  assert.equal(await missing.text(), await incorrect.text());
  assert.equal((await send(signed(registration), body, '/api/webhooks/' + randomUUID())).status, 401);
  assert.equal((await send(signed(registration, body, randomUUID(), Math.floor(Date.now() / 1000) - 301))).status, 401);
  const extra = JSON.stringify({ type: policy.eventType, data: { message: 'hello', extra: true } });
  assert.equal((await send(signed(registration, extra), extra)).status, 400);
  const overLimit = ' '.repeat(65_537);
  assert.equal((await send(signed(registration, overLimit), overLimit)).status, 413);
  const policyLimit = body + ' '.repeat(256);
  assert.equal((await send(signed(registration, policyLimit), policyLimit)).status, 400);
  const same = signed(registration);
  const results = await Promise.all([send(same), send(same)]);
  assert.deepEqual(results.map(response => response.status).sort(), [200, 202]);
  const completed = await results.find(response => response.status === 200)!.json() as { executionId: string; status: string };
  assert.equal(completed.status, 'success');
  const historical = await api('/executions/' + completed.executionId, 'GET', undefined, owner);
  assert.equal(historical.status, 200);
  const history = await historical.json() as { input: unknown; steps: { nodeType: string }[] };
  assert.deepEqual(history.input, { type: 'object', redacted: true });
  assert.deepEqual(history.steps.map(step => step.nodeType), ['webhookTrigger', 'delay']);
  assert.doesNotMatch(JSON.stringify(history), /redacted fixture|nxwh_|x-nexora/i);
  assert.equal((await api('/executions/' + completed.executionId, 'GET', undefined, other)).status, 404);
  assert.equal((await send(same)).status, 202);
  const scratch = await mkdtemp(join(tmpdir(), 'nexora-webhook-'));
  const restarted = spawn(process.execPath, ['-e', `
    const app = require(process.argv[1]).default;
    const server = app.listen(0, '127.0.0.1', () => process.send(server.address().port));
  `, require.resolve('../app')], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const ready = once(restarted, 'message', { signal: AbortSignal.timeout(5000) });
  const filename = join(scratch, 'event.json');
  try {
    await writeFile(filename, body);
    const [port] = await ready as [number];
    const { stdout } = await promisify(execFile)(process.execPath, [
      resolve(__dirname, '../../scripts/sign-webhook.cjs'), 'http://127.0.0.1:' + port + registration.receiverPath,
      registration.keyId, filename, same['X-Nexora-Delivery-Id'],
    ], { env: { ...process.env, NEXORA_WEBHOOK_SECRET: registration.signingSecret } });
    assert.match(stdout, /HTTP 202 \{"status":"duplicate"\}/);
  } finally {
    if (restarted.pid && restarted.exitCode === null && restarted.signalCode === null) {
      const stopped = once(restarted, 'exit');
      restarted.kill();
      await stopped;
    }
    await unlink(filename).catch(() => {});
    await rmdir(scratch);
  }
  const stats = await (await api('/executions/analytics', 'GET', undefined, owner)).json() as { metrics: { successful: number } };
  assert.equal(stats.metrics.successful, 1);

  const rotated = await api(path + '/keys', 'POST', { overlapSeconds: 300 }, owner);
  assert.equal(rotated.status, 201);
  const replacement = await rotated.json() as Secret;
  assert.notEqual(replacement.keyId, registration.keyId);
  assert.equal((await send(signed(registration))).status, 200);
  assert.equal((await api(path + '/keys/' + registration.keyId, 'DELETE', undefined, owner)).status, 204);
  assert.equal((await send(signed(registration))).status, 401);
  assert.equal((await send(signed(replacement))).status, 200);

  const prepare = mapper.prepareExecutionHistory;
  const inject = t.mock.method(mapper, 'prepareExecutionHistory', (...args: Parameters<typeof prepare>) => {
    const value = prepare(...args);
    return { ...value, steps: value.steps.map(step => ({ ...step, stepOrder: 0 })) };
  });
  const failedClaim = signed(replacement);
  try { assert.equal((await send(failedClaim)).status, 503); }
  finally { inject.mock.restore(); }
  const [claimed] = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.deliveryId, failedClaim['X-Nexora-Delivery-Id']));
  assert.equal(claimed?.state, 'claimed');
  assert.equal(claimed?.executionId, null);
  assert.equal((await send(failedClaim)).status, 202);
  assert.equal((await (await api('/executions/analytics', 'GET', undefined, owner)).json() as typeof stats).metrics.successful, 3);

  assert.equal((await enabled(false)).status, 200);
  assert.equal((await send(signed(replacement))).status, 401);
  assert.equal((await enabled(true)).status, 200);
  assert.equal((await api(workflowPath, 'PATCH', graph(60_000), owner)).status, 200);
  const timeout = await send(signed(replacement));
  assert.equal(timeout.status, 504);
  const timedOut = await timeout.json() as { executionId: string; status: string };
  assert.equal(timedOut.status, 'cancelled');
  const savedTimeout = await api('/executions/' + timedOut.executionId, 'GET', undefined, owner);
  assert.equal(savedTimeout.status, 200);
  const failingGraph = graph(20);
  assert.equal((await api(workflowPath, 'PATCH', { ...failingGraph, nodes: [
    failingGraph.nodes[0], { id: 'wait', type: 'transform', position, data: { operation: 'trim' } },
  ] }, owner)).status, 200);
  const failed = await send(signed(replacement));
  assert.equal(failed.status, 422);
  const failedReport = await failed.json() as { executionId: string; status: string };
  assert.equal(failedReport.status, 'failed');
  assert.equal((await api('/executions/' + failedReport.executionId, 'GET', undefined, owner)).status, 200);

  const branched = {
    nodes: [
      ...graph(1).nodes,
      { id: 'map', type: 'mapping', position, data: { mappings: [{ source: 'data.message', target: 'text' }], output: 'replace' } },
      { id: 'check', type: 'condition', position, data: { field: 'text', operator: 'equals', value: 'another value' } },
      { id: 'skip', type: 'delay', position, data: { durationMs: 60_000 } },
    ],
    edges: [
      { id: 'project', source: 'hook', target: 'map' },
      { id: 'decide', source: 'map', target: 'check' },
      { id: 'match', source: 'check', target: 'skip', sourceHandle: 'true' },
      { id: 'other', source: 'check', target: 'wait', sourceHandle: 'false' },
    ],
  };
  assert.equal((await api(workflowPath, 'PATCH', branched, owner)).status, 200);
  assert.equal((await enabled(true)).status, 200);
  const branchedDelivery = await send(signed(replacement));
  assert.equal(branchedDelivery.status, 200);
  const branchedReport = await branchedDelivery.json() as { executionId: string };
  const branchedHistory = await (await api('/executions/' + branchedReport.executionId, 'GET', undefined, owner)).json() as {
    steps: { nodeId: string; conditionResult: boolean | null }[];
  };
  assert.deepEqual(branchedHistory.steps.map(step => [step.nodeId, step.conditionResult]), [
    ['hook', null], ['map', null], ['check', false], ['wait', null],
  ]);
  assert.doesNotMatch(JSON.stringify(branchedHistory), /redacted fixture|data\.message|another value/);
  await t.test('stores one lead only for a verified delivery on the selected mapped branch', async () => {
    const leadGraph = {
      nodes: [
        branched.nodes[0],
        { id: 'map', type: 'mapping', position, data: {
          mappings: [{ source: 'data.fullName', target: 'name' }, { source: 'data.address', target: 'email' },
            { source: 'data.amount', target: 'budget' }], output: 'replace',
        } },
        { id: 'check', type: 'condition', position, data: { field: 'budget', operator: 'greaterThan', value: 0 } },
        { id: 'lead', type: 'saveLead', position, data: { namePath: 'name', emailPath: 'email', budgetPath: 'budget' } },
      ],
      edges: [...branched.edges.slice(0, 2), { id: 'write', source: 'check', target: 'lead', sourceHandle: 'true' }],
    };
    assert.equal((await api(workflowPath, 'PATCH', leadGraph, owner)).status, 200);
    const updated = await api(path, 'PATCH', { fields: { fullName: 'string', address: 'string', amount: 'number' } }, owner);
    assert.equal(updated.status, 200);
    const payload = (amount: number) => JSON.stringify({
      type: policy.eventType, data: { fullName: 'Signed Lead Fixture', address: 'signed-lead@example.test', amount },
    });
    const raw = payload(9345.67);
    assert.equal((await send({ 'Content-Type': 'application/json' }, raw)).status, 401);
    assert.equal((await send(signed(replacement, payload(0)), payload(0))).status, 200);
    const getLeads = () => db.select().from(leads).where(eq(leads.workflowId, workflowId));
    assert.deepEqual(await getLeads(), []);
    const headers = signed(replacement, raw);
    const delivered = await Promise.all([send(headers, raw), send(headers, raw)]);
    assert.deepEqual(delivered.map(response => response.status).sort(), [200, 202]);
    const { executionId } = await delivered.find(response => response.status === 200)!.json() as { executionId: string };
    const [lead, ...duplicates] = await getLeads();
    assert.ok(lead);
    assert.deepEqual(duplicates, []);
    assert.equal(lead.userId, ids[0]);
    assert.equal(lead.name, 'Signed Lead Fixture');
    assert.equal(lead.email, 'signed-lead@example.test');
    assert.equal(lead.budget, 9345.67);
    const response = await api('/executions/' + executionId, 'GET', undefined, owner);
    assert.equal(response.status, 200);
    const detail = await response.json() as { steps: { nodeType: string; output: unknown }[] };
    assert.deepEqual(detail.steps.map(step => step.nodeType), ['webhookTrigger', 'mapping', 'condition', 'saveLead']);
    assert.deepEqual(detail.steps.at(-1)?.output, { type: 'object', redacted: true });
    assert.doesNotMatch(JSON.stringify(detail), /Signed Lead Fixture|signed-lead@example|9345\.67/);
  });
  await t.test('Send Email uses verified mapped input, live recipient approval, and webhook deduplication', async sub => {
    const transport = mockResend(sub, 'live');
    const emailGraph = {
      nodes: [
        branched.nodes[0],
        { id: 'map', type: 'mapping', position, data: {
          mappings: [{ source: 'data.address', target: 'recipient' }, { source: 'data.fullName', target: 'customer' }],
          output: 'replace',
        } },
        { id: 'send', type: 'sendEmail', position, data: {
          recipientPath: 'recipient', subject: 'Webhook mail for {{customer}}', text: 'Private webhook body',
        } },
      ],
      edges: [{ id: 'project', source: 'hook', target: 'map' }, { id: 'deliver', source: 'map', target: 'send' }],
    };
    assert.equal((await api(workflowPath, 'PATCH', emailGraph, other)).status, 404);
    assert.equal((await api(workflowPath, 'PATCH', emailGraph, owner)).status, 200);
    const fields = { fullName: 'string', address: 'string' };
    assert.equal((await api(path, 'PATCH', { fields }, owner)).status, 200);
    const bodyFor = (address: string) => JSON.stringify({
      type: policy.eventType, data: { fullName: 'Signed Mail Fixture', address },
    });
    const raw = bodyFor('delivered@resend.dev');
    assert.equal((await send(signed(replacement, raw), raw + ' ')).status, 401);
    const forbidden = bodyFor('unapproved@example.test');
    assert.equal((await send(signed(replacement, forbidden), forbidden)).status, 422);
    assert.equal(transport.requests.length, 0);

    const headers = signed(replacement, raw);
    const responses = await Promise.all([send(headers, raw), send(headers, raw)]);
    assert.deepEqual(responses.map(response => response.status).sort(), [200, 202]);
    assert.equal((await send(headers, raw)).status, 202);
    const { executionId } = await responses.find(response => response.status === 200)!.json() as { executionId: string };
    assert.equal(transport.requests.length, 1);
    assert.deepEqual(transport.requests[0]?.message, {
      from: 'sender@example.test', to: 'delivered@resend.dev', subject: 'Webhook mail for Signed Mail Fixture',
      text: 'Private webhook body',
    });
    const historyPath = '/executions/' + executionId;
    assert.equal((await api(historyPath, 'GET', undefined, other)).status, 404);
    const response = await api(historyPath, 'GET', undefined, owner);
    assert.equal(response.status, 200);
    const history = await response.json() as { steps: { nodeType: string; input: unknown; output: unknown }[] };
    assert.deepEqual(history.steps.map(step => step.nodeType), ['webhookTrigger', 'mapping', 'sendEmail']);
    assert.deepEqual(history.steps.at(-1)?.input, { type: 'object', redacted: true });
    assert.deepEqual(history.steps.at(-1)?.output, { type: 'object', redacted: true });
    assert.doesNotMatch(JSON.stringify(history), /Signed Mail Fixture|Private webhook body|delivered@resend|mock-provider-id|re_fake_test_only/);
  });
  await t.test('verified webhooks branch on the numeric lead budget and enforce approval for the sales mailbox', async sub => {
    const transport = mockResend(sub, 'live');
    const email = 'delivered@resend.dev';
    const graph = salesNotificationGraph('webhookTrigger');
    assert.equal((await api(workflowPath, 'PATCH', graph, owner)).status, 200);
    assert.equal((await api(path, 'PATCH', { fields: { name: 'string', email: 'string', budget: 'number' } }, owner)).status, 200);
    const deliver = (budget: number) => {
      const raw = JSON.stringify({ type: policy.eventType, data: { name: 'Webhook Sales Fixture', email, budget } });
      return send(signed(replacement, raw), raw);
    };

    const blocked = await deliver(75_000);
    assert.equal(blocked.status, 422);
    assert.equal(transport.requests.length, 1);
    assert.equal((transport.requests[0]?.message as { to: string }).to, email);

    process.env.EMAIL_WEBHOOK_RECIPIENTS = `${email},${salesRecipient}`;
    for (const [budget, notify] of [[75_000, true], [30_000, false]] as const) {
      const sentBefore: number = transport.requests.length;
      const response = await deliver(budget);
      assert.equal(response.status, 200);
      const body = await response.json() as { executionId: string };
      assert.doesNotMatch(JSON.stringify(body), /sales@example\.test|mock-provider-id|re_fake_test_only/);
      const historical = await api('/executions/' + body.executionId, 'GET', undefined, owner);
      assert.equal(historical.status, 200);
      const detail = await historical.json() as { steps: { nodeId: string; conditionResult: boolean | null }[] };
      assert.deepEqual(detail.steps.map(step => step.nodeId), ['start', 'lead', 'welcome', 'budget', ...(notify ? ['sales'] : [])]);
      assert.equal(detail.steps.find(step => step.nodeId === 'budget')?.conditionResult, notify);
      assert.doesNotMatch(JSON.stringify(detail), /sales@example\.test|delivered@resend|Webhook Sales Fixture|mock-provider-id|re_fake_test_only/);
      const recipients = transport.requests.slice(sentBefore).map(request => (request.message as { to: string }).to);
      assert.deepEqual(recipients, [email, ...(notify ? [salesRecipient] : [])]);
    }
  });
  assert.equal((await api(path, 'DELETE', undefined, owner)).status, 204);
  assert.equal((await send(signed(replacement))).status, 401);
  assert.equal((await api('/executions/' + completed.executionId, 'GET', undefined, owner)).status, 200);
});
