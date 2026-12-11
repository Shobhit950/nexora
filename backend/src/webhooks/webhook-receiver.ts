import { and, eq, lte } from 'drizzle-orm';
import { db } from '../config/db';
import { webhookDeliveries as deliveries, webhookRegistrations as registrations, webhookSigningKeys as keys } from '../db/schema';
import { executeWebhookWorkflow } from '../engine/execution-engine';
import { saveExecution } from '../services/execution-history.service';
import { workflowEmailSender } from '../services/email.service';
import { workflowLeadWriter } from '../services/lead.service';
import { workflowSlackSender } from '../services/slack.service';
import { getWorkflow } from '../services/workflow.service';
import { decryptWebhookSecret, webhookEncryptionKey } from './webhook-encryption';
import { WebhookError } from './webhook-error';
import { validateWebhookRequest, VerifiedWebhookEvent, type WebhookRequest } from './webhook-event';
import { RegistrationError } from './webhook-registration';

const unauthorized = () => new RegistrationError(401, 'Webhook authentication failed.');
const retryLater = () => new RegistrationError(503, 'Webhook processing is unavailable.');

function fixedWindow(limit: number, capacity: number) {
  const counts = new Map<string, number>();
  let minute = -1;
  return (key: string) => {
    const current = Math.floor(Date.now() / 60_000);
    if (current !== minute) { counts.clear(); minute = current; }
    const count = counts.get(key);
    if ((count === undefined && counts.size >= capacity) || (count ?? 0) >= limit) return false;
    counts.set(key, (count ?? 0) + 1);
    return true;
  };
}

export const allowWebhookSource = fixedWindow(120, 4096);
const allowRegistration = fixedWindow(30, 4096);
const authenticationErrors = new Set([
  'MISSING_SIGNATURE', 'MALFORMED_SIGNATURE', 'UNSUPPORTED_VERSION', 'INVALID_SIGNATURE',
  'INVALID_TIMESTAMP', 'EXPIRED_TIMESTAMP', 'FUTURE_TIMESTAMP', 'INVALID_DELIVERY_ID', 'INVALID_KEY',
]);

export async function receiveWebhook(webhookId: string, request: WebhookRequest) {
  // Media and size checks have the same outcome for every registration ID.
  try { validateWebhookRequest(request); }
  catch (error) {
    if (error instanceof WebhookError && error.code === 'BODY_TOO_LARGE') {
      throw new RegistrationError(413, 'Webhook body is too large.');
    }
    throw new RegistrationError(415, 'Use uncompressed UTF-8 JSON.');
  }
  const master = webhookEncryptionKey();
  if (!master) throw retryLater();
  const { keyId, deliveryId, signature, timestamp } = request.signatureHeaders;
  if (typeof keyId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(keyId)
      || typeof deliveryId !== 'string' || typeof signature !== 'string' || typeof timestamp !== 'string') throw unauthorized();
  const [match] = await db.select({ registration: registrations, key: keys }).from(registrations)
    .innerJoin(keys, and(eq(keys.webhookId, registrations.id), eq(keys.id, keyId)))
    .where(and(eq(registrations.id, webhookId), eq(registrations.enabled, true)));
  if (!match) throw unauthorized();
  const { registration, key } = match;
  let secretToken;
  try { secretToken = decryptWebhookSecret(key.encryptedSecret, master, webhookId, keyId); }
  catch { throw unauthorized(); }

  let claimedId: string | undefined;
  let denial: RegistrationError | undefined;
  let event: VerifiedWebhookEvent;
  try {
    event = await VerifiedWebhookEvent.accept(request, {
      webhookId,
      key: {
        id: keyId, secretToken, activeFrom: Math.floor(key.activeFrom.getTime() / 1000),
        ...(key.verifyUntil && { verifyUntil: Math.floor(key.verifyUntil.getTime() / 1000) }),
        ...(key.revokedAt && { revokedAt: Math.floor(key.revokedAt.getTime() / 1000) }),
      },
    }, {
      async claim({ deliveryId, nowSeconds, expiresAt }) {
        if (!allowRegistration(webhookId)) {
          denial = new RegistrationError(429, 'Webhook rate limit exceeded.');
          throw denial;
        }
        return db.transaction(async tx => {
          // Serialize claims with changes to the registration or its signing keys.
          const [current] = await tx.select().from(registrations).where(eq(registrations.id, webhookId)).for('share');
          const [signingKey] = await tx.select().from(keys).where(and(eq(keys.id, keyId), eq(keys.webhookId, webhookId)));
          if (!current?.enabled || current.revision !== registration.revision || !signingKey || signingKey.revokedAt
              || (signingKey.verifyUntil && signingKey.verifyUntil.getTime() <= Date.now())) {
            denial = unauthorized();
            throw denial;
          }
          const identity = and(eq(deliveries.webhookId, webhookId), eq(deliveries.deliveryId, deliveryId));
          const receivedAt = new Date(nowSeconds * 1000);
          await tx.delete(deliveries).where(and(identity, lte(deliveries.expiresAt, receivedAt)));
          const [claim] = await tx.insert(deliveries).values({
            webhookId, deliveryId, receivedAt, expiresAt: new Date(expiresAt * 1000),
          }).onConflictDoNothing({ target: [deliveries.webhookId, deliveries.deliveryId] }).returning({ id: deliveries.id });
          claimedId = claim?.id;
          return claim ? 'claimed' : 'duplicate';
        });
      },
    }, (type, data) => request.rawBody.length <= registration.maxBodyBytes && type === registration.eventType &&
      Object.entries(data).every(([field, value]) => Object.hasOwn(registration.fields, field) &&
        registration.fields[field] === (value === null ? 'null' : typeof value)) &&
      Object.keys(data).length === Object.keys(registration.fields).length);
  } catch (error) {
    if (denial) throw denial;
    if (error instanceof WebhookError) {
      if (authenticationErrors.has(error.code)) throw unauthorized();
      if (error.code === 'DUPLICATE_DELIVERY') return { status: 'duplicate' as const, httpStatus: 202 };
      if (error.code === 'DELIVERY_STORE_UNAVAILABLE') throw retryLater();
      throw new RegistrationError(400, 'Webhook event was rejected.');
    }
    throw error;
  }

  if (!claimedId) throw retryLater();
  const claim = claimedId;
  const workflow = await getWorkflow(registration.userId, registration.workflowId);
  const result = workflow && await executeWebhookWorkflow(
    workflow, event, undefined, workflowLeadWriter(workflow),
    workflowEmailSender({
      ownerId: workflow.userId, workflowId: workflow.id, executionId: claim, trigger: 'webhook',
    }),
    workflowSlackSender(workflow.userId),
  );
  if (!workflow || !result || (result.status === 'failed' && result.error.code === 'INVALID_GRAPH')) {
    await db.update(deliveries).set({ state: 'rejected' }).where(eq(deliveries.id, claim));
    throw new RegistrationError(422, 'Webhook workflow is unavailable.');
  }
  // A sender disconnect does not abandon an already claimed execution.
  const executionId = await saveExecution(registration.userId, VerifiedWebhookEvent.executionInput(event),
    { ...result, workflowId: workflow.id, workflowName: workflow.name, source: 'webhook' },
    async (tx, id) => {
      await tx.update(deliveries).set({ state: result.status, executionId: id }).where(eq(deliveries.id, claim));
    });
  return { status: result.status, executionId,
    httpStatus: result.status === 'cancelled' ? 504 : result.status === 'failed' ? 422 : 200 };
}
