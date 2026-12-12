import { createHash } from 'node:crypto';
import { Resend } from 'resend';
import { z } from 'zod';
import { SendEmailError, type EmailSender } from '../engine/executors/send-email.executor';
import { emailAddressSchema } from '../validators/send-email.schema';

type DeliveryContext = {
  ownerId: string;
  workflowId: string;
  executionId: string;
  trigger: 'manual' | 'webhook' | 'schedule';
};
const executionIdentity = z.uuid();

function recipientAllowlist(value: string | undefined) {
  if (!value || value.length > 8_160) return;
  const addresses = value.split(',').map(address => address.trim());
  if (addresses.length > 32 || addresses.some(address => !emailAddressSchema.safeParse(address).success)) return;
  // Preserve local-part case and compare the domain case-insensitively.
  return new Set(addresses.map(normalizeAddress));
}

function normalizeAddress(address: string) {
  const domainStart = address.lastIndexOf('@') + 1;
  return address.slice(0, domainStart) + address.slice(domainStart).toLowerCase();
}

function deliveryConfig() {
  const mode = process.env.EMAIL_SEND_MODE ?? 'disabled';
  if (mode === 'disabled') throw new SendEmailError('Email delivery is disabled.');
  const apiKey = process.env.RESEND_API_KEY;
  const from = emailAddressSchema.safeParse(process.env.EMAIL_FROM);
  // SDK debug mode can log provider error bodies containing message data.
  if ((mode !== 'test' && mode !== 'live') || !apiKey || !/^re_[A-Za-z0-9_-]+$/.test(apiKey)
      || !from.success || process.env.RESEND_DEBUG === 'true') {
    throw new SendEmailError('Email delivery is unavailable.');
  }
  return { mode, apiKey, from: from.data };
}

let currentMinute = -1;
let attempts = 0;
const ownerAttempts = new Map<string, number>();

function takeSendSlot(ownerId: string) {
  const minute = Math.floor(Date.now() / 60_000);
  if (minute !== currentMinute) {
    currentMinute = minute;
    attempts = 0;
    ownerAttempts.clear();
  }
  const ownerCount = ownerAttempts.get(ownerId) ?? 0;
  if (attempts >= 20 || ownerCount >= 5) throw new SendEmailError('Email delivery rate limit exceeded.');
  attempts++;
  ownerAttempts.set(ownerId, ownerCount + 1);
}

export function workflowEmailSender({ ownerId, workflowId, executionId, trigger }: DeliveryContext): EmailSender {
  return async (message, nodeId, signal) => {
    signal.throwIfAborted();
    if ((trigger !== 'manual' && trigger !== 'webhook' && trigger !== 'schedule') ||
        ![ownerId, workflowId, executionId].every(id => executionIdentity.safeParse(id).success)) {
      throw new SendEmailError('Send Email requires an authorized workflow execution.');
    }
    const { mode, apiKey, from } = deliveryConfig();
    if (mode === 'test' || trigger !== 'manual') {
      const allowlist = recipientAllowlist(mode === 'test' ? process.env.EMAIL_TEST_RECIPIENTS
        : trigger === 'webhook' ? process.env.EMAIL_WEBHOOK_RECIPIENTS : process.env.EMAIL_SCHEDULE_RECIPIENTS);
      if (!allowlist?.has(normalizeAddress(message.to))) throw new SendEmailError('Email recipient is not approved for this delivery mode.');
    }
    takeSendSlot(ownerId);

    const digest = createHash('sha256').update(JSON.stringify([trigger, ownerId, workflowId, executionId, nodeId])).digest('hex');
    const idempotencyKey = 'nexora/send-email/' + digest;
    try {
      const resend = new Resend(apiKey, { baseUrl: 'https://api.resend.com' });
      const { to, subject, text } = message;
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
      const { data, error } = await resend.emails.send({ from, to, subject, text }, { idempotencyKey, signal: requestSignal });
      requestSignal.throwIfAborted();
      if (!error && typeof data?.id === 'string' && data.id) return;
    } catch {
      signal.throwIfAborted();
    }
    throw new SendEmailError('The email provider did not confirm acceptance.');
  };
}
