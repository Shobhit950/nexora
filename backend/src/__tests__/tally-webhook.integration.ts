import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { test } from 'node:test';
import { eq, inArray } from 'drizzle-orm';
import app from '../app';
import { db } from '../config/db';
import { leads, users, webhookDeliveries, webhookSigningKeys } from '../db/schema';
import { signAccessToken } from '../services/access-token.service';
import { decryptWebhookSecret } from '../webhooks/webhook-encryption';
import { json, startTestServer } from './workflow-run.fixtures';

const position = { x: 0, y: 0 };
const graph = (durationMs = 10) => ({
  nodes: [
    { id: 'hook', type: 'webhookTrigger', position, data: {} },
    { id: 'lead', type: 'saveLead', position, data: { namePath: 'data.name', emailPath: 'data.email', budgetPath: 'data.budget' } },
    { id: 'check', type: 'condition', position, data: { field: 'data.budget', operator: 'greaterThan', value: 50000 } },
    { id: 'slack', type: 'sendSlack', position, data: { text: 'New high-value lead!\nName: {{data.name}}\nEmail: {{data.email}}\nBudget: INR {{data.budget}}' } },
    { id: 'wait', type: 'delay', position, data: { durationMs } },
  ],
  edges: [
    { id: 'input', source: 'hook', target: 'lead' },
    { id: 'classify', source: 'lead', target: 'check' },
    { id: 'notify', source: 'check', sourceHandle: 'true', target: 'slack' },
    { id: 'skip', source: 'check', sourceHandle: 'false', target: 'wait' },
  ],
});

test('Tally uses encrypted owner-scoped configuration, delivery claims, and redacted workflow history', { timeout: 30_000 }, async t => {
  const master = randomBytes(32);
  t.mock.property(process, 'env', {
    ...process.env, WEBHOOK_ENCRYPTION_KEY: master.toString('base64'),
    SLACK_WEBHOOK_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  });
  const server = await startTestServer(app);
  const userIds = [randomUUID(), randomUUID()];
  t.after(async () => {
    try {
      await server.close();
      await db.delete(users).where(inArray(users.id, userIds));
    } finally {
      await db.$client.end();
    }
  });
  await db.insert(users).values(userIds.map(id => ({ id, name: 'Tally fixture', email: id + '@example.test', passwordHash: 'fixture' })));
  const [owner, other] = userIds.map(signAccessToken);
  const slackUrl = 'https://hooks.slack.com/services/T00000000/B00000000/mock_tally_webhook_credential';
  const calls: unknown[] = [];
  const fetchLocal = globalThis.fetch;
  let slackStatus = 200;
  t.mock.method(globalThis, 'fetch', async (target: string, init?: RequestInit) => {
    if (target.startsWith(server.url + '/')) return fetchLocal(target, init);
    assert.equal(target, slackUrl);
    calls.push(JSON.parse(String(init?.body)));
    return new Response('ok', { status: slackStatus });
  });

  const api = (path: string, method: string, token?: string, payload?: unknown) => fetch(server.url + '/api' + path, {
    method, ...(payload !== undefined ? json(payload, token) : { headers: token ? { Authorization: 'Bearer ' + token } : {} }),
  });
  const workflow = await api('/workflows', 'POST', owner, { name: 'Tally lead demo' });
  assert.equal(workflow.status, 201);
  const { id: workflowId } = await workflow.json() as { id: string };
  assert.equal((await api('/workflows/' + workflowId, 'PATCH', owner, graph())).status, 200);
  assert.equal((await api('/integrations/slack', 'PUT', owner, { webhookUrl: slackUrl })).status, 200);
  const collection = '/webhook-registrations';
  const signingSecret = randomBytes(32).toString('base64url');
  const tallyConfig = {
    formId: 'FixtureForm',
    mappings: {
      name: { by: 'label', value: 'Full Name' }, email: { by: 'key', value: 'question_Email' },
      budget: { by: 'label', value: 'Project Budget (INR)' },
    },
  };
  const config = { provider: 'tally', workflowId, tallyConfig, maxBodyBytes: 4096 };
  assert.equal((await api(collection, 'POST', owner, config)).status, 400);
  assert.equal((await api(collection, 'POST', other, { ...config, signingSecret })).status, 404);
  const creation = await api(collection, 'POST', owner, { ...config, signingSecret });
  assert.equal(creation.status, 201);
  const created = await creation.text();
  assert.ok(!created.includes(signingSecret));
  const { id, receiverPath, enabled, provider } = JSON.parse(created) as {
    id: string; receiverPath: string; enabled: boolean; provider: string;
  };
  assert.equal(enabled, false);
  assert.equal(provider, 'tally');
  const path = collection + '/' + id;
  const metadata = await (await api(path, 'GET', owner)).text();
  const [stored] = await db.select().from(webhookSigningKeys).where(eq(webhookSigningKeys.webhookId, id));
  assert.ok(stored);
  for (const response of [created, metadata, await (await api(collection, 'GET', owner)).text()]) {
    assert.ok(!response.includes(signingSecret) && !response.includes(stored.encryptedSecret));
  }
  assert.equal(decryptWebhookSecret(stored.encryptedSecret, master, id, stored.id), signingSecret);
  assert.equal((await api(path, 'GET', other)).status, 404);
  assert.equal((await api(path, 'PATCH', other, { signingSecret, tallyConfig })).status, 404);
  assert.equal((await api(path + '/keys', 'POST', owner, {})).status, 422);

  const payload = (budget: number, submissionId = randomUUID()) => ({
    eventId: randomUUID(), eventType: 'FORM_RESPONSE',
    data: {
      formId: tallyConfig.formId, submissionId,
      submissionPdfUrl: 'https://example.test/?accessToken=hiddenFixture&signature=redactedFixture',
      fields: [
        { key: 'question_Name', label: 'Full Name', value: 'Private Demo Lead' },
        { key: 'question_Email', label: 'Email Address', value: 'private-lead@example.test' },
        { key: 'question_Budget', label: 'Project Budget (INR)', value: budget },
        { key: 'question_Optional', label: 'Ignored', value: 'hiddenFixture' },
      ],
    },
  });
  const raw = (value: unknown) => JSON.stringify(value);
  const signature = (value: unknown, secret = signingSecret) => createHmac('sha256', secret).update(raw(value)).digest('base64');
  const target = server.url + receiverPath;
  const deliver = (value: unknown, signed = signature(value), extra: Record<string, string> = {}) =>
    fetch(target, {
      method: 'POST', body: raw(value), headers: { 'Content-Type': 'application/json', 'Tally-Signature': signed, ...extra },
    });
  const high = payload(75000);
  assert.equal((await deliver(high)).status, 401);
  assert.equal((await api(path, 'PATCH', owner, { enabled: true })).status, 200);
  assert.equal((await api(path, 'PATCH', owner, { provider: 'nexora' })).status, 400);
  assert.equal((await api(path, 'PATCH', owner, { signingSecret })).status, 409);
  assert.equal((await deliver(high, 'invalid', { 'X-Nexora-Key-Id': stored.id })).status, 401);
  const duplicates = await new Promise<number | undefined>((resolve, reject) => {
    const body = raw(high);
    const req = request(target, {
      method: 'POST', headers: [
        'Host', new URL(target).host, 'Content-Type', 'application/json', 'Content-Length', String(Buffer.byteLength(body)),
        'Tally-Signature', signature(high), 'Tally-Signature', signature(high),
      ],
    }, res => { res.resume(); res.once('end', () => resolve(res.statusCode)); });
    req.once('error', reject);
    req.end(body);
  });
  assert.equal(duplicates, 401);

  const concurrent = await Promise.all([deliver(high), deliver(high)]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 202]);
  const low = await deliver(payload(50000));
  assert.equal(low.status, 200);
  for (const [response, decision, node] of [[concurrent.find(result => result.status === 200)!, true, 'slack'], [low, false, 'wait']] as const) {
    const { executionId } = await response.json() as { executionId: string };
    const detail = await api('/executions/' + executionId, 'GET', owner);
    assert.equal(detail.status, 200);
    const text = await detail.text();
    const history = JSON.parse(text) as { source: string; input: unknown; steps: { nodeId: string; conditionResult: boolean | null }[] };
    assert.equal(history.source, 'webhook');
    assert.deepEqual(history.input, { type: 'object', redacted: true });
    assert.deepEqual(history.steps.map(step => step.nodeId), ['hook', 'lead', 'check', node]);
    assert.equal(history.steps[2]?.conditionResult, decision);
    assert.doesNotMatch(text, /private.lead|Private Demo Lead|hiddenFixture|redactedFixture/i);
    assert.ok(!text.includes(signingSecret) && !text.includes(slackUrl) && !text.includes(signature(high)));
    assert.equal((await api('/executions/' + executionId, 'GET', other)).status, 404);
  }
  assert.equal(calls.length, 1);
  assert.match(JSON.stringify(calls[0]), /Private Demo Lead.*private-lead@example.test.*75000/);
  const storedLeads = await db.select().from(leads).where(eq(leads.workflowId, workflowId));
  assert.deepEqual(storedLeads.map(lead => [lead.userId, lead.budget]).sort((a, b) => Number(a[1]) - Number(b[1])),
    [[userIds[0], 50000], [userIds[0], 75000]]);
  const claims = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, id));
  assert.equal(claims.length, 2);
  assert.ok(claims.every(claim => claim.expiresAt.getTime() - claim.receivedAt.getTime() === 48 * 60 * 60 * 1000));

  slackStatus = 502;
  const failed = payload(60000);
  assert.equal((await deliver(failed)).status, 422);
  assert.equal((await deliver(failed)).status, 202);
  assert.equal(calls.length, 2);
  assert.equal((await api('/workflows/' + workflowId, 'PATCH', owner, graph(6000))).status, 200);
  const timedOut = payload(100);
  const timeout = await deliver(timedOut);
  assert.equal(timeout.status, 504);
  assert.equal((await timeout.json() as { status: string }).status, 'cancelled');
  assert.equal((await deliver(timedOut)).status, 202);

  assert.equal((await api(path, 'PATCH', owner, { enabled: false })).status, 200);
  const replacement = randomBytes(32).toString('base64url');
  const rotation = await api(path, 'PATCH', owner, { signingSecret: replacement });
  assert.equal(rotation.status, 200);
  assert.ok(!(await rotation.text()).includes(replacement));
  assert.equal((await api(path, 'PATCH', owner, { enabled: true })).status, 200);
  const replay = { ...high, eventId: randomUUID() };
  assert.equal((await deliver(replay)).status, 401);
  assert.equal((await deliver(replay, signature(replay, replacement))).status, 202);
});
