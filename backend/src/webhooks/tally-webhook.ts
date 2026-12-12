import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { TallyFieldSelector, TallyWebhookConfig, WebhookFields } from '../db/schema';
import { leadValuesSchema } from '../validators/save-lead.schema';
import { isSafeWorkflowJson } from '../validators/workflow-json';
import { WebhookError } from './webhook-error';
import { decodeWebhookJson, type AuthenticatedWebhook, type WebhookRequest } from './webhook-event';

export const tallyEventType = 'tally.lead.submitted';
export const tallyFields = { name: 'string', email: 'string', budget: 'number' } satisfies WebhookFields;
export const tallyDeliveryRetentionSeconds = 48 * 60 * 60;
const tallyId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const selector = z.discriminatedUnion('by', [
  z.strictObject({ by: z.literal('key'), value: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/) }),
  z.strictObject({ by: z.literal('label'), value: z.string().max(256).refine(value => value.trim().length > 0 && !/\p{Cc}/u.test(value)) }),
]);
export const tallyConfigSchema = z.strictObject({
  formId: tallyId,
  mappings: z.strictObject({ name: selector, email: selector, budget: selector }),
}).refine(({ mappings }) => new Set(Object.values(mappings).map(({ by, value }) => by + ':' + value)).size === 3);
export const tallySecretSchema = z.string().min(16).max(256)
  .refine(value => value.trim() === value && !/\p{Cc}/u.test(value));

const formResponse = z.object({
  eventType: z.literal('FORM_RESPONSE'),
  data: z.object({ formId: tallyId, submissionId: tallyId, fields: z.array(z.unknown()) }),
});

function mappedField(fields: unknown[], source: TallyFieldSelector, used: Set<number>) {
  let match = -1;
  let value: unknown;
  fields.forEach((field, index) => {
    if (!field || typeof field !== 'object' || Array.isArray(field)) return;
    const record = field as Record<string, unknown>;
    if (record[source.by] !== source.value) return;
    if (match !== -1 || used.has(index)) throw new WebhookError('INVALID_EVENT');
    match = index;
    value = record.value;
  });
  if (match === -1) throw new WebhookError('INVALID_EVENT');
  used.add(match);
  return value;
}

export function authenticateTallyWebhook(
  { rawBody, tallySignature }: WebhookRequest,
  config: TallyWebhookConfig, secret: string, receivedAt = Math.floor(Date.now() / 1000),
): AuthenticatedWebhook {
  if (tallySignature === undefined) throw new WebhookError('MISSING_SIGNATURE');
  if (typeof tallySignature !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(tallySignature)) {
    throw new WebhookError('MALFORMED_SIGNATURE');
  }
  const signature = Buffer.from(tallySignature, 'base64');
  if (signature.toString('base64') !== tallySignature) throw new WebhookError('MALFORMED_SIGNATURE');

  // Tally's verifier signs JSON.stringify(parsedBody). Decode the original bytes
  // locally, retaining all fields for the MAC before selecting workflow data.
  const json = decodeWebhookJson(rawBody);
  if (!isSafeWorkflowJson(json)) throw new WebhookError('INVALID_BODY');
  const expected = createHmac('sha256', secret).update(JSON.stringify(json), 'utf8').digest();
  if (!timingSafeEqual(expected, signature)) throw new WebhookError('INVALID_SIGNATURE');

  const payload = formResponse.safeParse(json);
  if (!payload.success || payload.data.data.formId !== config.formId) throw new WebhookError('INVALID_EVENT');
  const { formId, submissionId, fields } = payload.data.data;
  const used = new Set<number>();
  const values = leadValuesSchema.safeParse({
    name: mappedField(fields, config.mappings.name, used),
    email: mappedField(fields, config.mappings.email, used),
    budget: mappedField(fields, config.mappings.budget, used),
  });
  if (!values.success || [values.data.name, values.data.email].some(value =>
    value.includes(secret) || /[?&](?:accessToken|signature)=/i.test(value))) throw new WebhookError('INVALID_EVENT');

  const deliveryId = 'tally_' + createHash('sha256').update(JSON.stringify([formId, submissionId])).digest('hex').slice(0, 58);
  return { payload: { type: tallyEventType, data: values.data }, deliveryId, receivedAt };
}
