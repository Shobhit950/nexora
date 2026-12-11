import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { mockResend } from '../../__tests__/email.fixtures';
import { workflowEmailSender } from '../../services/email.service';
import { sendEmailConfigSchema } from '../../validators/send-email.schema';
import { executeWorkflow } from '../execution-engine';
import type { EmailMessage } from '../executors/send-email.executor';

const position = { x: 0, y: 0 };
const node = {
  id: 'email', type: 'sendEmail', position,
  data: { recipientPath: 'contact.email', subject: 'Hello {{contact.name}}', text: 'Budget {{budget}}\nActive {{active}}' },
};
const graph = {
  nodes: [{ id: 'start', type: 'manualTrigger', position, data: {} }, node],
  edges: [{ id: 'send', source: 'start', target: 'email' }],
};
const input = { contact: { email: 'delivered@resend.dev', name: 'Demo {{budget}}' }, budget: 0, active: false, extra: 'ignored' };
const context = { ownerId: randomUUID(), workflowId: randomUUID(), executionId: randomUUID(), trigger: 'manual' } as const;
const message = { to: input.contact.email, subject: 'Hello Demo {{budget}}', text: 'Budget 0\nActive false' };

test('Send Email validates strict settings and renders fields once while preserving workflow JSON', async () => {
  assert.ok(sendEmailConfigSchema.safeParse(node.data).success);
  assert.ok(sendEmailConfigSchema.safeParse({ ...node.data, recipientMode: 'dynamic' }).success);
  for (const invalid of [
    { from: 'sender@example.test' }, { subject: 'Hi\r\nBcc: bad@example.test' },
    { text: '{{contact.name.toUpperCase()}}' }, { text: '{{{contact.name}}}' },
    { text: '{{ contact.name }' }, { text: '{{items[4294967295]}}' }, { text: '{{headers.Authorization}}' },
    { recipientPath: 'constructor.email' }, { text: '{{budget}}'.repeat(17) }, { subject: 'x'.repeat(201) },
    { text: 'x'.repeat(5_001) }, { text: 'Bearer clearly-not-a-real-token' },
  ]) assert.equal(sendEmailConfigSchema.safeParse({ ...node.data, ...invalid }).success, false);
  const calls: EmailMessage[] = [];
  const sendEmail = async (details: EmailMessage, nodeId: string) => {
    assert.equal(nodeId, 'email');
    calls.push(details);
  };
  const result = await executeWorkflow(graph, { ...input, sendEmail: 'preserved' }, { sendEmail });
  assert.equal(result.status, 'success');
  assert.deepEqual(calls, [message]);
  assert.deepEqual(result.output, { ...input, sendEmail: 'preserved', sendEmail2: { status: 'accepted' } });
});

test('Send Email validates a fixed address and renders the same templates without a recipient source', async () => {
  const { subject, text } = node.data;
  const settings = { recipientMode: 'static', subject, text } as const;
  for (const recipientEmail of [undefined, '', 'invalid', 'one@example.test,two@example.test', 're_not_a_real_key_123@example.test']) {
    const parsed = sendEmailConfigSchema.safeParse({ ...settings, recipientEmail });
    assert.equal(parsed.success, false);
    assert.deepEqual(parsed.error?.issues.map(issue => [issue.path, issue.message]), [
      [['recipientEmail'], 'Use a single valid email address.'],
    ]);
  }
  const recipientEmail = 'sales@example.test';
  const staticData = { ...settings, recipientEmail };
  assert.equal(sendEmailConfigSchema.safeParse({ ...staticData, recipientPath: 'contact.email' }).success, false);
  const calls: EmailMessage[] = [];
  const result = await executeWorkflow({ ...graph, nodes: [graph.nodes[0], { ...node, data: staticData }] },
    { ...input, contact: { name: input.contact.name } }, { sendEmail: async details => { calls.push(details); } });
  assert.equal(result.status, 'success');
  assert.deepEqual(calls, [{ ...message, to: recipientEmail }]);
});

test('Send Email fails safely on invalid runtime fields and absent context', async () => {
  const absent = await executeWorkflow(graph, { ...input, userId: 'fake-owner' });
  assert.ok(absent.status === 'failed');
  assert.equal(absent.error.message, 'Send Email requires an authorized workflow.');
  let calls = 0;
  const sendEmail = async () => { calls++; };
  for (const contact of [{ name: input.contact.name }, { ...input.contact, email: 'malformed' }]) {
    const failed = await executeWorkflow(graph, { ...input, contact }, { sendEmail });
    assert.ok(failed.status === 'failed');
    assert.equal(failed.error.message, 'Send Email requires a valid recipient address.');
  }
  for (const invalid of [
    { ...input, contact: { ...input.contact, email: 'first@example.test,second@example.test' } },
    { ...input, contact: { ...input.contact, email: 'test@example.test\r\nBcc: bad@example.test' } },
    { ...input, contact: { ...input.contact, name: 'Customer\nBcc: bad@example.test' } },
    { ...input, contact: { ...input.contact, name: 'x'.repeat(201) } },
    { ...input, budget: null }, { ...input, budget: { nested: true } },
    { ...input, budget: 'Bearer clearly-not-a-real-token' },
    { ...input, budget: 'x'.repeat(1_001) },
  ]) assert.equal((await executeWorkflow(graph, invalid, { sendEmail })).status, 'failed');
  const blocked = await executeWorkflow(graph, input, { sendEmail, signal: AbortSignal.abort() });
  assert.equal(blocked.status, 'cancelled');
  assert.equal(calls, 0);
});

test('Resend sends plain text with stable, scoped idempotency keys and safe failures', async t => {
  const transport = mockResend(t);
  const signal = new AbortController().signal;
  const first = workflowEmailSender(context);
  await first(message, 'email', signal);
  await workflowEmailSender(context)(message, 'email', signal);
  await first(message, 'another-node', signal);
  await workflowEmailSender({ ...context, executionId: randomUUID() })(message, 'email', signal);
  await workflowEmailSender({ ...context, ownerId: randomUUID() })(message, 'email', signal);
  const [original, retry, nextNode, nextRun, otherOwner] = transport.requests;
  assert.deepEqual(original?.message, { from: 'sender@example.test', ...message });
  assert.equal(original?.key, retry?.key);
  assert.equal(new Set([original?.key, nextNode?.key, nextRun?.key, otherOwner?.key]).size, 4);

  transport.replyWith(async () => Response.json({ message: 'private provider error delivered@resend.dev' }, { status: 400 }));
  const result = await executeWorkflow(graph, input, { sendEmail: first });
  assert.ok(result.status === 'failed');
  assert.equal(result.error.message, 'The email provider did not confirm acceptance.');
  assert.doesNotMatch(JSON.stringify(result.error), /private provider error|delivered@resend.dev/);
  assert.equal(transport.requests.length, 6);
});

test('Delivery mode and rate limits fail closed before making provider requests', async t => {
  t.mock.method(Date, 'now', () => 1_800_000_000_000);
  const transport = mockResend(t);
  const signal = new AbortController().signal;
  const send = workflowEmailSender(context);
  const sendWebhook = workflowEmailSender({ ...context, trigger: 'webhook' });
  await assert.rejects(workflowEmailSender({ ...context, executionId: '' })(message, 'email', signal), /authorized workflow execution/);
  delete process.env.EMAIL_SEND_MODE;
  await assert.rejects(send(message, 'email', signal), /delivery is disabled/);
  process.env.EMAIL_SEND_MODE = 'typo';
  await assert.rejects(send(message, 'email', signal), /delivery is unavailable/);
  process.env.EMAIL_SEND_MODE = 'test';
  const rejected = { ...message, to: 'unapproved@example.test' };
  await assert.rejects(send(rejected, 'email', signal), /recipient is not approved/);
  process.env.EMAIL_TEST_RECIPIENTS = '*';
  await assert.rejects(send(message, 'email', signal), /recipient is not approved/);
  process.env.EMAIL_SEND_MODE = 'live';
  delete process.env.EMAIL_WEBHOOK_RECIPIENTS;
  await assert.rejects(sendWebhook(message, 'email', signal), /recipient is not approved/);
  process.env.EMAIL_WEBHOOK_RECIPIENTS = message.to;
  await assert.rejects(sendWebhook(rejected, 'email', signal), /recipient is not approved/);
  delete process.env.RESEND_API_KEY;
  await assert.rejects(send(message, 'email', signal), /delivery is unavailable/);
  process.env.RESEND_API_KEY = 're_fake_test_only';
  process.env.EMAIL_FROM = 'sender@example.test\r\nCc: other@example.test';
  await assert.rejects(send(message, 'email', signal), /delivery is unavailable/);
  process.env.EMAIL_FROM = 'sender@example.test';
  process.env.RESEND_DEBUG = 'true';
  await assert.rejects(send(message, 'email', signal), /delivery is unavailable/);
  process.env.RESEND_DEBUG = 'false';
  assert.equal(transport.requests.length, 0);

  await Promise.all(Array.from({ length: 5 }, (_, i) => send(rejected, 'node-' + i, signal)));
  await assert.rejects(sendWebhook(message, 'another-node', signal), /rate limit exceeded/);
  for (let i = 0; i < 3; i++) {
    const sendAnother = workflowEmailSender({ ...context, ownerId: randomUUID() });
    await Promise.all(Array.from({ length: 5 }, (_, i) => sendAnother(message, 'node-' + i, signal)));
  }
  await assert.rejects(workflowEmailSender({ ...context, ownerId: randomUUID() })(message, 'email', signal), /rate limit exceeded/);
  assert.equal(transport.requests.length, 20);
});

test('Send Email propagates cancellation and workflow timeout to the SDK request', async t => {
  const transport = mockResend(t);
  const events = new EventEmitter();
  transport.replyWith(async signal => {
    events.emit('request');
    await setTimeout(3_000, undefined, { signal });
    return Response.json({ id: 'unexpected-acceptance' });
  });
  const sendEmail = workflowEmailSender(context);
  const controller = new AbortController();
  const started = once(events, 'request');
  const pending = executeWorkflow(graph, input, { sendEmail, signal: controller.signal });
  await started;
  controller.abort();
  const aborted = await pending;
  assert.ok(aborted.status === 'cancelled' && aborted.error.code === 'ABORTED');
  const timedOut = await executeWorkflow(graph, input, { sendEmail, timeoutMs: 150 });
  assert.ok(timedOut.status === 'cancelled' && timedOut.error.code === 'TIMEOUT');
  assert.equal(transport.requests.length, 2);
  assert.ok(transport.requests.every(request => request.signal.aborted));
});

test('live scheduled email uses its own recipient limit and a stable occurrence key', async t => {
  t.mock.method(Date, 'now', () => 1_800_000_180_000);
  const transport = mockResend(t);
  process.env.EMAIL_SEND_MODE = 'live';
  process.env.EMAIL_WEBHOOK_RECIPIENTS = message.to;
  delete process.env.EMAIL_SCHEDULE_RECIPIENTS;
  const scheduled = { ...context, trigger: 'schedule' as const };
  const send = workflowEmailSender(scheduled);
  const signal = new AbortController().signal;
  await assert.rejects(send(message, 'email', signal), /recipient is not approved/);
  assert.equal(transport.requests.length, 0);
  process.env.EMAIL_SCHEDULE_RECIPIENTS = message.to;
  await send(message, 'email', signal);
  await workflowEmailSender(scheduled)(message, 'email', signal);
  await workflowEmailSender({ ...scheduled, executionId: randomUUID() })(message, 'email', signal);
  assert.equal(transport.requests.length, 3);
  assert.equal(transport.requests[0]?.key, transport.requests[1]?.key);
  assert.notEqual(transport.requests[0]?.key, transport.requests[2]?.key);
});
