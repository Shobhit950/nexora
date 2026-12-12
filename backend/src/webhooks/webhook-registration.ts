import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../config/db';
import { publicWebhookOrigin } from '../config/env';
import { webhookRegistrations as registrations, webhookSigningKeys as keys, workflows } from '../db/schema';
import { validateExecutionGraph } from '../engine/graph-validator';
import type { ExecutionTransaction } from '../services/execution-history.service';
import { containsCredential } from '../validators/workflow-json';
import { tallyConfigSchema, tallyEventType, tallyFields, tallySecretSchema } from './tally-webhook';
import { encryptWebhookSecret, webhookEncryptionKey } from './webhook-encryption';
import { generateWebhookSigningSecret } from './webhook-signature';

const allowedField = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/)
  .refine(value => !/^(constructor|prototype)$|nxwh_[A-Za-z0-9_-]{43}/i.test(value) && !containsCredential({ [value]: null }));
const maxBodyBytes = z.number().int().min(32).max(65536);
const policy = {
  eventType: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/)
    .refine(value => !/nxwh_[A-Za-z0-9_-]{43}/i.test(value) && !containsCredential(value)),
  fields: z.record(allowedField, z.enum(['string', 'number', 'boolean', 'null']))
    .refine(fields => Object.keys(fields).length <= 32),
  maxBodyBytes,
};
export const createRegistrationSchema = z.union([
  z.strictObject({ workflowId: z.uuid(), provider: z.literal('nexora').optional(), ...policy }),
  z.strictObject({
    workflowId: z.uuid(), provider: z.literal('tally'), tallyConfig: tallyConfigSchema,
    signingSecret: tallySecretSchema, maxBodyBytes,
  }),
]);
export const updateRegistrationSchema = z.strictObject({
  ...policy, enabled: z.boolean(), tallyConfig: tallyConfigSchema, signingSecret: tallySecretSchema,
}).partial()
  .refine(patch => Object.keys(patch).length > 0);
export const rotationSchema = z.strictObject({ overlapSeconds: z.number().int().min(0).max(300).default(0) });
export const registrationQuerySchema = z.strictObject({ workflowId: z.uuid().optional(), offset: z.string().regex(/^\d{1,6}$/).transform(Number).optional() });

export class RegistrationError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function owner(userId: string, id: string) {
  return and(eq(registrations.userId, userId), eq(registrations.id, id));
}

function requireEncryptionKey() {
  const key = webhookEncryptionKey();
  if (!key) throw new RegistrationError(503, 'Webhook key storage is unavailable.');
  return key;
}

function metadata(row: typeof registrations.$inferSelect) {
  const { revision: _revision, userId: _userId, ...safe } = row;
  return { ...safe, receiverPath: '/api/webhooks/' + row.id, ...(publicWebhookOrigin && { publicWebhookOrigin }) };
}

async function addKey(
  tx: ExecutionTransaction, webhookId: string, encryptionKey: Buffer, activeFrom: Date,
  signingSecret = generateWebhookSigningSecret(),
) {
  const keyId = randomUUID();
  await tx.insert(keys).values({
    id: keyId, webhookId, activeFrom, encryptedSecret: encryptWebhookSecret(signingSecret, encryptionKey, webhookId, keyId),
  });
  return { keyId, signingSecret };
}

export async function createRegistration(userId: string, input: z.infer<typeof createRegistrationSchema>) {
  const encryptionKey = requireEncryptionKey();
  const { workflowId } = input;
  const tally = input.provider === 'tally';
  const settings = tally
    ? { provider: input.provider, tallyConfig: input.tallyConfig, eventType: tallyEventType, fields: tallyFields }
    : { provider: 'nexora' as const, eventType: input.eventType, fields: input.fields };
  return db.transaction(async tx => {
    const [workflow] = await tx.select({ id: workflows.id }).from(workflows)
      .where(and(eq(workflows.id, workflowId), eq(workflows.userId, userId))).for('key share');
    if (!workflow) throw new RegistrationError(404, 'Workflow not found.');
    const [registration] = await tx.insert(registrations)
      .values({ ...settings, userId, workflowId, maxBodyBytes: input.maxBodyBytes }).onConflictDoNothing().returning();
    if (!registration) throw new RegistrationError(409, 'This workflow already has a webhook registration.');
    const key = await addKey(tx, registration.id, encryptionKey, clock(), tally ? input.signingSecret : undefined);
    return tally ? metadata(registration) : { ...metadata(registration), ...key };
  });
}

function clock() { return new Date(Math.floor(Date.now() / 1000) * 1000); }

export async function listRegistrations(userId: string, workflowId?: string, offset = 0) {
  const rows = await db.select().from(registrations).where(and(eq(registrations.userId, userId),
    workflowId ? eq(registrations.workflowId, workflowId) : undefined))
    .orderBy(desc(registrations.createdAt), asc(registrations.id)).limit(51).offset(offset);
  return { items: rows.slice(0, 50).map(metadata), nextOffset: rows.length > 50 ? offset + 50 : null };
}

export async function getRegistration(userId: string, id: string) {
  const rows = await db.select({ registration: registrations,
    key: { id: keys.id, activeFrom: keys.activeFrom, verifyUntil: keys.verifyUntil, revokedAt: keys.revokedAt },
  }).from(registrations).leftJoin(keys, eq(registrations.id, keys.webhookId)).where(owner(userId, id))
    .orderBy(desc(keys.activeFrom), asc(keys.id));
  const first = rows[0];
  if (!first) throw new RegistrationError(404, 'Webhook registration not found.');
  return { ...metadata(first.registration), keys: rows.flatMap(row => row.key ? [row.key] : []) };
}

async function lockRegistration(tx: ExecutionTransaction, userId: string, id: string) {
  const [registration] = await tx.select().from(registrations).where(owner(userId, id)).for('update');
  if (!registration) throw new RegistrationError(404, 'Webhook registration not found.');
  return registration;
}

export async function updateRegistration(userId: string, id: string, patch: z.infer<typeof updateRegistrationSchema>) {
  return db.transaction(async tx => {
    const registration = await lockRegistration(tx, userId, id);
    const { signingSecret, ...settings } = patch;
    if (registration.provider === 'tally') {
      if (patch.fields !== undefined || patch.eventType !== undefined) {
        throw new RegistrationError(422, 'Tally uses the fixed lead event policy.');
      }
      if ((patch.tallyConfig || signingSecret || patch.maxBodyBytes !== undefined) &&
          (registration.enabled || patch.enabled === true)) {
        throw new RegistrationError(409, 'Disable the Tally webhook before changing its settings.');
      }
      if (signingSecret) {
        const master = requireEncryptionKey();
        const now = clock();
        await tx.update(keys).set({ revokedAt: now }).where(and(eq(keys.webhookId, id), isNull(keys.revokedAt)));
        await addKey(tx, id, master, now, signingSecret);
      }
    } else if (patch.tallyConfig || signingSecret) {
      throw new RegistrationError(422, 'Tally settings require a Tally webhook registration.');
    }
    if (patch.enabled === true) {
      requireEncryptionKey();
      const [workflow] = await tx.select().from(workflows)
        .where(and(eq(workflows.id, registration.workflowId), eq(workflows.userId, userId)));
      if (!workflow || !validateExecutionGraph(workflow, false, 'webhookTrigger').valid) {
        throw new RegistrationError(422, 'Save an executable Webhook Trigger workflow before enabling this registration.');
      }
      const [active] = await tx.select({ id: keys.id }).from(keys).where(and(eq(keys.webhookId, id), isNull(keys.revokedAt), isNull(keys.verifyUntil))).limit(1);
      if (!active) throw new RegistrationError(422, 'Rotate the signing key before enabling this registration.');
    }
    const [saved] = await tx.update(registrations).set({ ...settings, updatedAt: new Date(),
      revision: sql`${registrations.revision} + 1` }).where(owner(userId, id)).returning();
    if (!saved) throw new RegistrationError(404, 'Webhook registration not found.');
    return metadata(saved);
  });
}

export async function rotateSigningKey(userId: string, id: string, overlapSeconds: number) {
  const encryptionKey = requireEncryptionKey();
  return db.transaction(async tx => {
    const registration = await lockRegistration(tx, userId, id);
    if (registration.provider !== 'nexora') throw new RegistrationError(422, 'Replace the Tally signing secret in webhook settings.');
    const now = clock();
    const expires = new Date(now.getTime() + overlapSeconds * 1000);
    await tx.update(keys).set({ verifyUntil: sql`least(${keys.verifyUntil}, ${expires.toISOString()}::timestamptz)` })
      .where(and(eq(keys.webhookId, id), isNull(keys.revokedAt)));
    return addKey(tx, id, encryptionKey, now);
  });
}

export async function revokeSigningKey(userId: string, id: string, keyId: string) {
  await db.transaction(async tx => {
    const registration = await lockRegistration(tx, userId, id);
    if (registration.provider !== 'nexora') throw new RegistrationError(422, 'Disable the Tally webhook or replace its signing secret.');
    const [key] = await tx.update(keys).set({ revokedAt: sql`coalesce(${keys.revokedAt}, now())` })
      .where(and(eq(keys.webhookId, id), eq(keys.id, keyId))).returning({ id: keys.id });
    if (!key) throw new RegistrationError(404, 'Webhook signing key not found.');
  });
}

export async function deleteRegistration(userId: string, id: string) {
  const [row] = await db.delete(registrations).where(owner(userId, id)).returning({ id: registrations.id });
  if (!row) throw new RegistrationError(404, 'Webhook registration not found.');
}
