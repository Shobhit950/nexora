import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { eq, inArray } from 'drizzle-orm';
import app from '../app';
import { db } from '../config/db';
import { slackConnections, users } from '../db/schema';
import { signAccessToken } from '../services/access-token.service';
import { json, startTestServer } from './workflow-run.fixtures';

test('Slack routes isolate encrypted connections, record test status, and execute as the workflow owner', async t => {
  t.mock.property(process, 'env', {
    ...process.env,
    SLACK_WEBHOOK_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    WEBHOOK_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  });
  const server = await startTestServer(app);
  const ids = [randomUUID(), randomUUID()];
  t.after(async () => {
    await server.close();
    try { await db.delete(users).where(inArray(users.id, ids)); }
    finally { await db.$client.end(); }
  });
  await db.insert(users).values(ids.map(id => ({ id, name: 'Slack Fixture', email: id + '@example.test', passwordHash: 'fixture' })));
  const [owner, other] = ids.map(signAccessToken);
  const path = '/integrations/slack';
  const webhookUrl = 'https://hooks.slack.com/services/T00000000/B00000000/mock_only_webhook_token';
  const otherUrl = webhookUrl + '_other';
  const captured: { url: string; body: unknown }[] = [];
  const fetchLocal = globalThis.fetch;
  let slackStatus = 200;
  let slackBody = 'ok';
  t.mock.method(globalThis, 'fetch', async (target: string, init?: RequestInit) => {
    if (target.startsWith(server.url + '/')) return fetchLocal(target, init);
    assert.ok([webhookUrl, otherUrl].includes(target));
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.method, 'POST');
    assert.ok(init.signal);
    captured.push({ url: target, body: JSON.parse(String(init.body)) });
    return new Response(slackStatus === 200 ? slackBody : 'fixture provider response ' + target, { status: slackStatus });
  });

  function api(route: string, method: string, token?: string, data?: unknown) {
    const init = data === undefined ? { headers: token ? { Authorization: 'Bearer ' + token } : {} } : json(data, token);
    return fetch(server.url + '/api' + route, { method, ...init });
  }
  for (const [verb, route] of [['GET', path], ['PUT', path], ['POST', path + '/test'], ['DELETE', path]]) {
    assert.equal((await api(route!, verb!)).status, 401);
  }
  assert.equal((await api(path, 'PUT', owner, { webhookUrl, userId: ids[1] })).status, 400);
  assert.equal((await api(path, 'PUT', owner, { webhookUrl: 'https://example.test/' })).status, 400);
  const save = await api(path, 'PUT', owner, { webhookUrl });
  assert.equal(save.status, 200);
  assert.equal(save.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await save.json(), { state: 'configured', verifiedAt: null });
  const [stored] = await db.select().from(slackConnections).where(eq(slackConnections.userId, ids[0]!));
  assert.ok(stored && !stored.encryptedUrl.includes(webhookUrl));
  assert.deepEqual(await (await api(path, 'GET', other)).json(), { state: 'not-configured', verifiedAt: null });
  assert.equal((await api(path + '/test', 'POST', other)).status, 422);
  assert.equal(captured.length, 0);

  const verified = await api(path + '/test', 'POST', owner);
  assert.equal(verified.status, 200);
  const status = await verified.json() as { state: string; verifiedAt: string };
  assert.equal(status.state, 'verified');
  assert.ok(Number.isFinite(Date.parse(status.verifiedAt)));
  assert.match(JSON.stringify(captured[0]?.body), /Nexora Slack connection test/);
  slackStatus = 403;
  const failure = await api(path + '/test', 'POST', owner);
  assert.equal(failure.status, 502);
  assert.doesNotMatch(await failure.text(), /hooks\.slack\.com|fixture provider/);
  assert.deepEqual(await (await api(path, 'GET', owner)).json(), { ...status, state: 'needs-attention' });
  slackStatus = 200;
  slackBody = 'unexpected provider response';
  assert.equal((await api(path + '/test', 'POST', owner)).status, 502);
  slackBody = 'ok';
  assert.equal((await api(path, 'PUT', other, { webhookUrl: otherUrl })).status, 200);

  const created = await api('/workflows', 'POST', owner, { name: 'Slack flow' });
  const { id } = await created.json() as { id: string };
  const workflow = '/workflows/' + id;
  const position = { x: 0, y: 0 };
  const graph = {
    nodes: [
      { id: 'start', type: 'manualTrigger', position, data: {} },
      { id: 'slack', type: 'sendSlack', position, data: { text: 'Hello {{name}}' } },
    ],
    edges: [{ id: 'send', source: 'start', target: 'slack' }],
  };
  assert.equal((await api(workflow, 'PATCH', owner, graph)).status, 200);
  assert.equal((await api(workflow + '/run', 'POST', other, { input: {} })).status, 404);
  const secretInput = await api(workflow + '/run', 'POST', owner, { input: { name: webhookUrl } });
  assert.equal(secretInput.status, 400);
  assert.doesNotMatch(await secretInput.text(), /hooks\.slack\.com/);
  const result = await api(workflow + '/run', 'POST', owner, { input: { name: 'Slack Fixture <@test>' } });
  assert.equal(result.status, 200);
  const run = await result.json() as { executionId: string; output: unknown };
  assert.deepEqual(run.output, { name: 'Slack Fixture <@test>', sendSlack: { status: 'accepted' } });
  assert.equal(captured.at(-1)?.url, webhookUrl);
  assert.deepEqual(captured.at(-1)?.body, {
    text: 'Hello Slack Fixture &lt;@test&gt;', mrkdwn: false, unfurl_links: false, unfurl_media: false,
    blocks: [{ type: 'section', text: { type: 'plain_text', text: 'Hello Slack Fixture <@test>' } }],
  });
  const history = await (await api('/executions/' + run.executionId, 'GET', owner)).text();
  assert.doesNotMatch(history, /Slack Fixture|hooks\.slack\.com/);

  const webhookGraph = {
    ...graph,
    nodes: [
      { id: 'start', type: 'webhookTrigger', position, data: {} },
      { id: 'slack', type: 'sendSlack', position, data: { text: 'Hello {{data.name}}' } },
    ],
  };
  assert.equal((await api(workflow, 'PATCH', owner, webhookGraph)).status, 200);
  const registration = await api('/webhook-registrations', 'POST', owner, {
    workflowId: id, eventType: 'lead.saved', fields: { name: 'string' }, maxBodyBytes: 512,
  });
  assert.equal(registration.status, 201);
  const webhook = await registration.json() as { id: string; keyId: string; signingSecret: string; receiverPath: string };
  assert.equal((await api('/webhook-registrations/' + webhook.id, 'PATCH', owner, { enabled: true })).status, 200);
  const raw = JSON.stringify({ type: 'lead.saved', data: { name: 'Webhook fixture' } });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const deliveryId = randomUUID();
  const prefix = ['nexora-webhook.v1', webhook.id, webhook.keyId, timestamp, deliveryId, ''].join('\n');
  const signature = createHmac('sha256', Buffer.from(webhook.signingSecret.slice(5), 'base64url')).update(prefix).update(raw).digest('hex');
  const signed = () => fetch(server.url + webhook.receiverPath, {
    method: 'POST', body: raw, headers: {
      'Content-Type': 'application/json', 'X-Nexora-Key-Id': webhook.keyId, 'X-Nexora-Timestamp': timestamp,
      'X-Nexora-Delivery-Id': deliveryId, 'X-Nexora-Signature': 'v1=' + signature,
    },
  });
  assert.equal((await signed()).status, 200);
  assert.equal((await signed()).status, 202);
  assert.equal(captured.at(-1)?.url, webhookUrl);
  assert.match(JSON.stringify(captured.at(-1)?.body), /Hello Webhook fixture/);
  assert.equal((await api(workflow, 'PATCH', owner, graph)).status, 200);

  assert.equal((await api(path, 'DELETE', other)).status, 204);
  assert.equal((await api(path, 'DELETE', owner)).status, 204);
  assert.equal((await api(path + '/test', 'POST', owner)).status, 422);
  assert.equal((await api(workflow + '/run', 'POST', owner, { input: { name: 'Fixture' } })).status, 500);
  assert.deepEqual(await (await api(path, 'GET', owner)).json(), { state: 'not-configured', verifiedAt: null });
  assert.equal(captured.length, 5);
});
