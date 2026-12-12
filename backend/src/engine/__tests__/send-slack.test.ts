import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { slackWebhookUrl, sendSlackConfigSchema } from '../../validators/slack.schema';
import { decryptWebhookSecret, encryptWebhookSecret, readEncryptionKey } from '../../webhooks/webhook-encryption';
import { executeWorkflow } from '../execution-engine';

const url = 'https://hooks.slack.com/services/T00000000/B00000000/mock_only_webhook_token';
test('Slack URL validation rejects alternate destinations and ambiguous URL forms', () => {
  assert.ok(slackWebhookUrl.safeParse(url).success);
  for (const invalid of [
    url.replace('https:', 'http:'), url.replace('hooks.slack.com', 'hooks.slack.com.attacker.invalid'),
    url.replace('hooks.slack.com', 'hooks.slack.com:443'), url.replace('hooks.slack.com', 'user@hooks.slack.com'),
    url.replace('hooks.slack.com', '127.0.0.1'), url + '?x=1', url + '#fragment', url + '\n',
    url.replace('/services/', '/alternate/'), url.replace('T00000000', '%5400000000'), url + '/child',
  ]) assert.equal(slackWebhookUrl.safeParse(invalid).success, false);
});
test('Slack encryption is randomized, authenticated, and scoped to the owner', () => {
  const key = randomBytes(32);
  assert.deepEqual(readEncryptionKey(key.toString('base64')), key);
  assert.equal(readEncryptionKey('invalid'), undefined);
  const cipher = encryptWebhookSecret(url, key, 'slack-incoming', 'owner');
  assert.notEqual(cipher, encryptWebhookSecret(url, key, 'slack-incoming', 'owner'));
  assert.ok(!cipher.includes(url));
  assert.equal(decryptWebhookSecret(cipher, key, 'slack-incoming', 'owner'), url);
  assert.throws(() => decryptWebhookSecret(cipher, key, 'slack-incoming', 'other-owner'));
  assert.throws(() => decryptWebhookSecret(cipher, randomBytes(32), 'slack-incoming', 'owner'));
});

test('Send Slack Message reads mapped fields and only runs on the selected branch', async () => {
  const position = { x: 0, y: 0 };
  const nodes = [
    { id: 'start', type: 'manualTrigger', position, data: {} },
    { id: 'map', type: 'mapping', position, data: { mappings: [{ source: 'lead.name', target: 'display' }] } },
    { id: 'check', type: 'condition', position, data: { field: 'budget', operator: 'greaterThan', value: 50 } },
    { id: 'send', type: 'sendSlack', position, data: { text: 'Lead {{display}} has budget {{budget}}' } },
    { id: 'wait', type: 'delay', position, data: { durationMs: 1 } },
  ];
  const edges = [
    { id: 'first', source: 'start', target: 'map' },
    { id: 'next', source: 'map', target: 'check' },
    { id: 'yes', source: 'check', target: 'send', sourceHandle: 'true' },
    { id: 'no', source: 'check', target: 'wait', sourceHandle: 'false' },
  ];
  const graph = { nodes, edges };
  const input = { lead: { name: 'Example' }, budget: 90 };
  assert.equal(sendSlackConfigSchema.safeParse({ text: url }).success, false);
  assert.equal(sendSlackConfigSchema.safeParse({ text: 'Hi', webhookUrl: url }).success, false);
  const messages: string[] = [];
  const sendSlack = async (text: string) => { messages.push(text); };
  const report = await executeWorkflow(graph, input, { sendSlack });
  assert.deepEqual(report.output, { ...input, display: 'Example', sendSlack: { status: 'accepted' } });
  assert.deepEqual(messages, ['Lead Example has budget 90']);
  assert.equal((await executeWorkflow(graph, { ...input, budget: 0 }, { sendSlack })).nodes.at(-1)?.nodeId, 'wait');
  assert.equal((await executeWorkflow(graph, input)).status, 'failed');
  assert.equal((await executeWorkflow(graph, { ...input, lead: { name: url } }, { sendSlack })).status, 'failed');
  assert.equal((await executeWorkflow(graph, input, { sendSlack, signal: AbortSignal.abort() })).status, 'cancelled');
  assert.equal(messages.length, 1);
});
