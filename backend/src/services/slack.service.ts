import { and, eq } from 'drizzle-orm';
import { db } from '../config/db';
import { slackConnections } from '../db/schema';
import { SlackDeliveryError, type SlackSender } from '../engine/executors/send-slack.executor';
import { slackWebhookUrl } from '../validators/slack.schema';
import { decryptWebhookSecret, encryptWebhookSecret, readEncryptionKey } from '../webhooks/webhook-encryption';

const purpose = 'slack-incoming';
const notConfigured = { state: 'not-configured', verifiedAt: null } as const;
const statusColumns = { state: slackConnections.state, verifiedAt: slackConnections.verifiedAt };

function encryptionKey() {
  const key = readEncryptionKey(process.env.SLACK_WEBHOOK_ENCRYPTION_KEY);
  if (!key) throw new SlackDeliveryError('Slack connection encryption is unavailable.', 503);
  return key;
}

export async function getSlackStatus(userId: string) {
  const [row] = await db.select(statusColumns).from(slackConnections).where(eq(slackConnections.userId, userId));
  return row ?? notConfigured;
}

export async function saveSlackConnection(userId: string, webhookUrl: string) {
  const validated = slackWebhookUrl.safeParse(webhookUrl);
  if (!validated.success) throw new SlackDeliveryError('Enter a Slack Incoming Webhook URL.');
  const encryptedUrl = encryptWebhookSecret(validated.data, encryptionKey(), purpose, userId);
  const values = { encryptedUrl, state: 'configured' as const, verifiedAt: null };
  const [row] = await db.insert(slackConnections).values({ userId, ...values })
    .onConflictDoUpdate({ target: slackConnections.userId, set: values }).returning(statusColumns);
  return row!;
}

export async function deleteSlackConnection(userId: string) {
  await db.delete(slackConnections).where(eq(slackConnections.userId, userId));
}

let minute = -1;
const attempts = new Map<string, number>();
let total = 0;
function takeSlot(userId: string) {
  const now = Math.floor(Date.now() / 60_000);
  if (now !== minute) {
    minute = now;
    attempts.clear();
    total = 0;
  }
  const count = attempts.get(userId) ?? 0;
  if (count >= 10 || total >= 60) throw new SlackDeliveryError('Slack delivery rate limit exceeded.', 429);
  attempts.set(userId, count + 1);
  total++;
}

async function postSlackMessage(webhookUrl: string, text: string, signal: AbortSignal) {
  // Strict validation before egress keeps the destination on Slack's HTTPS webhook host.
  if (!slackWebhookUrl.safeParse(webhookUrl).success) throw new Error('Invalid webhook destination.');
  const fallback = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const response = await fetch(webhookUrl, {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: fallback, mrkdwn: false, unfurl_links: false, unfurl_media: false,
      blocks: [{ type: 'section', text: { type: 'plain_text', text } }],
    }),
  });
  if (response.status !== 200 || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new Error('Slack request failed.');
  }
  const reader = response.body.getReader();
  let reply = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (reply.length + value.byteLength > 16) throw new Error('Invalid Slack response.');
      reply += Buffer.from(value).toString('utf8');
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (reply.trim() !== 'ok') throw new Error('Invalid Slack response.');
}

async function deliver(userId: string, text: string, signal: AbortSignal, test = false) {
  signal.throwIfAborted();
  const [connection] = await db.select().from(slackConnections).where(eq(slackConnections.userId, userId));
  if (!connection) throw new SlackDeliveryError('Connect Slack in Integrations before sending a message.');
  const key = encryptionKey();
  signal.throwIfAborted();
  takeSlot(userId);

  // An in-flight delivery may only update the credential version it used.
  const current = and(eq(slackConnections.userId, userId), eq(slackConnections.encryptedUrl, connection.encryptedUrl));
  try {
    const url = decryptWebhookSecret(connection.encryptedUrl, key, purpose, userId);
    await postSlackMessage(url, text, signal);
  } catch {
    signal.throwIfAborted();
    await db.update(slackConnections).set({ state: 'needs-attention' }).where(current);
    throw new SlackDeliveryError('Slack did not confirm delivery. Check your connection and try again.', 502);
  }
  signal.throwIfAborted();
  if (test) {
    await db.update(slackConnections).set({ state: 'verified', verifiedAt: new Date() }).where(current);
  }
}

export function workflowSlackSender(userId: string): SlackSender {
  return (text, signal) => deliver(userId, text, signal);
}

export async function testSlackConnection(userId: string, signal: AbortSignal) {
  await deliver(userId, 'Nexora Slack connection test.', signal, true);
  return getSlackStatus(userId);
}
