import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import type { TallyWebhookConfig } from '../db/schema';
import { authenticateTallyWebhook, tallyConfigSchema } from '../webhooks/tally-webhook';
import { WebhookError } from '../webhooks/webhook-error';

const secret = 'test-only-local-signing-secret';
const config: TallyWebhookConfig = {
  formId: 'TestForm',
  mappings: {
    name: { by: 'key', value: 'question_Name' },
    email: { by: 'label', value: 'Email Address' },
    budget: { by: 'key', value: 'question_Budget' },
  },
};
const fields = [
  { key: 'question_Name', label: 'Full Name', value: 'Demo Lead' },
  { key: 'question_Email', label: 'Email Address', value: 'lead@example.test' },
  { key: 'question_Budget', label: 'Project Budget', value: 75000 },
  { key: 'question_File', label: 'Unmapped file', value: [{ url: 'https://example.test/?accessToken=fixture' }] },
];
const payload = {
  eventType: 'FORM_RESPONSE',
  data: { formId: config.formId, submissionId: 'LocalSubmission', fields, accessToken: 'redacted-fixture' },
};
const sign = (value: unknown) => createHmac('sha256', secret).update(JSON.stringify(value)).digest('base64');
const authenticate = (value: unknown, tallySignature: string | readonly string[] | null = sign(value)) =>
  authenticateTallyWebhook({
    method: 'POST', contentType: 'application/json', rawBody: Buffer.from(JSON.stringify(value, null, 2)),
    signatureHeaders: {}, ...(tallySignature !== null && { tallySignature }),
  }, config, secret, 1234);
const errorCode = (code: WebhookError['code']) => (error: unknown) => error instanceof WebhookError && error.code === code;

test('Tally verifies canonical JSON and emits only normalized lead fields', () => {
  const event = authenticate(payload);
  assert.deepEqual(event, {
    receivedAt: 1234, deliveryId: event.deliveryId,
    payload: { type: 'tally.lead.submitted', data: { name: 'Demo Lead', email: 'lead@example.test', budget: 75000 } },
  });
  assert.match(event.deliveryId, /^tally_[a-f0-9]{58}$/);
  assert.equal(authenticate({ ...payload, eventId: 'retry-event-id' }).deliveryId, event.deliveryId);
  assert.notEqual(authenticate({ ...payload, data: { ...payload.data, submissionId: 'next' } }).deliveryId, event.deliveryId);
  assert.deepEqual(tallyConfigSchema.parse(config), config);
});

test('Tally rejects missing, duplicate, malformed, and invalid signatures and changed payloads', () => {
  const signature = sign(payload);
  assert.throws(() => authenticate(payload, null), errorCode('MISSING_SIGNATURE'));
  assert.throws(() => authenticate(payload, [signature, signature]), errorCode('MALFORMED_SIGNATURE'));
  assert.throws(() => authenticate(payload, signature.slice(0, -1)), errorCode('MALFORMED_SIGNATURE'));
  assert.throws(() => authenticate(payload, Buffer.alloc(32).toString('base64')), errorCode('INVALID_SIGNATURE'));
  assert.throws(() => authenticate({ ...payload, eventType: 'changed' }, signature), errorCode('INVALID_SIGNATURE'));
});

test('Tally rejects incorrect forms and event types, bad budgets, and missing or ambiguous answers', () => {
  assert.throws(() => authenticate({ ...payload, eventType: 'FORM_UPDATED' }), errorCode('INVALID_EVENT'));
  assert.throws(() => authenticate({ ...payload, data: { ...payload.data, formId: 'OtherForm' } }), errorCode('INVALID_EVENT'));
  for (const value of ['75000', -1, null, 'NaN', { amount: 75000 }]) {
    const data = { ...payload.data, fields: fields.map(field => field.key === 'question_Budget' ? { ...field, value } : field) };
    assert.throws(() => authenticate({ ...payload, data }), errorCode('INVALID_EVENT'));
  }
  for (const changed of [
    fields.slice(0, 2),
    [...fields, { key: 'question_Duplicate', label: 'Email Address', value: 'another@example.test' }],
    [...fields, { key: 'question_Name', label: 'Extra name', value: 'Duplicate name' }],
    [{ ...fields[0], value: 'https://example.test/?accessToken=fixture' }, ...fields.slice(1)],
    [{ ...fields[0], value: secret }, ...fields.slice(1)],
  ]) {
    assert.throws(() => authenticate({ ...payload, data: { ...payload.data, fields: changed } }), errorCode('INVALID_EVENT'));
  }
});
