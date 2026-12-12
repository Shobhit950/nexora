import { TextDecoder } from 'node:util';
import { z } from 'zod';
import type { WorkflowJsonValue } from '../db/workflow.types';
import { containsCredential, isSafeWorkflowJson } from '../validators/workflow-json';
import { webhookDeliveryRetentionSeconds, type WebhookDeliveryStore } from './webhook-delivery-store';
import { WebhookError } from './webhook-error';
import {
  checkWebhookBodySize, verifyWebhookSignature, type WebhookSignatureHeaders, type WebhookVerificationOptions,
} from './webhook-signature';

type JsonObject = Record<string, WorkflowJsonValue>;
const eventType = z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/);
const eventBodySchema = z.strictObject({
  type: eventType,
  data: z.custom<JsonObject>(value => value !== null && typeof value === 'object' &&
    !Array.isArray(value) && isSafeWorkflowJson(value)),
});
const jsonMediaType = /^application\/json(?:[ \t]*;[ \t]*charset[ \t]*=[ \t]*(?:utf-8|"utf-8"))?$/i;
const webhookCredential = /nxwh_[A-Za-z0-9_-]{43}|v[0-9]{1,3}=[0-9a-f]{64}/i;
const webhookHeader = /"x-nexora-(?:signature|timestamp|delivery-id|key-id)"\s*:/i;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export type WebhookEventInput = {
  event: { type: string; deliveryId: string; receivedAt: string };
  data: JsonObject;
};

export type WebhookRequest = {
  method: string;
  contentType?: string | readonly string[];
  contentEncoding?: string | readonly string[];
  rawBody: Buffer;
  signatureHeaders: WebhookSignatureHeaders;
  tallySignature?: string | readonly string[];
};

export type AuthenticatedWebhook = {
  payload: unknown;
  deliveryId: string;
  receivedAt: number;
};

export function validateWebhookRequest(request: WebhookRequest): void {
  const { method, contentType, contentEncoding, rawBody } = request;
  if (method !== 'POST') throw new WebhookError('METHOD_NOT_ALLOWED');
  if (typeof contentType !== 'string' || !jsonMediaType.test(contentType.trim()) ||
      (contentEncoding !== undefined && (typeof contentEncoding !== 'string' ||
       contentEncoding.trim().toLowerCase() !== 'identity'))) {
    throw new WebhookError('UNSUPPORTED_CONTENT_TYPE');
  }
  checkWebhookBodySize(rawBody);
}

export function decodeWebhookJson(body: Buffer): unknown {
  checkWebhookBodySize(body);
  try {
    return JSON.parse(decoder.decode(body)) as unknown;
  } catch {
    throw new WebhookError('INVALID_BODY');
  }
}

function validatePayload(json: unknown) {
  const parsed = eventBodySchema.safeParse(json);
  if (!parsed.success || containsCredential(parsed.data)) throw new WebhookError('INVALID_EVENT');
  const serialized = JSON.stringify(parsed.data);
  if (webhookCredential.test(serialized) || webhookHeader.test(serialized)) throw new WebhookError('INVALID_EVENT');
  return parsed.data;
}

export function authenticateNexoraWebhook(request: WebhookRequest, options: WebhookVerificationOptions): AuthenticatedWebhook {
  const { rawBody, signatureHeaders } = request;
  const { deliveryId, receivedAt } = verifyWebhookSignature(rawBody, signatureHeaders, options);
  return { payload: decodeWebhookJson(rawBody), deliveryId, receivedAt };
}

export class VerifiedWebhookEvent {
  #input?: WebhookEventInput;

  private constructor() {}

  static async accept(
    request: WebhookRequest, options: WebhookVerificationOptions, deliveries: WebhookDeliveryStore,
    acceptsPayload?: (type: string, data: Readonly<JsonObject>) => boolean,
  ): Promise<VerifiedWebhookEvent> {
    return this.acceptProvider(request, options.webhookId, deliveries,
      request => authenticateNexoraWebhook(request, options), acceptsPayload);
  }

  static async acceptProvider(
    request: WebhookRequest, webhookId: string, deliveries: WebhookDeliveryStore,
    authenticate: (request: WebhookRequest) => AuthenticatedWebhook,
    acceptsPayload?: (type: string, data: Readonly<JsonObject>) => boolean,
    retentionSeconds = webhookDeliveryRetentionSeconds,
  ): Promise<VerifiedWebhookEvent> {
    validateWebhookRequest(request);
    const { deliveryId, receivedAt, payload } = authenticate({ ...request, rawBody: Buffer.from(request.rawBody) });
    const { type, data } = validatePayload(payload);
    if (webhookCredential.test(deliveryId) || (acceptsPayload && !acceptsPayload(type, data))) throw new WebhookError('INVALID_EVENT');

    let claim;
    try {
      claim = await deliveries.claim({
        webhookId,
        deliveryId,
        nowSeconds: receivedAt,
        expiresAt: receivedAt + retentionSeconds,
      });
    } catch {
      throw new WebhookError('DELIVERY_STORE_UNAVAILABLE');
    }
    if (claim === 'duplicate') throw new WebhookError('DUPLICATE_DELIVERY');
    if (claim !== 'claimed') throw new WebhookError('DELIVERY_STORE_UNAVAILABLE');

    const verified = new VerifiedWebhookEvent();
    verified.#input = { event: { type, deliveryId, receivedAt: new Date(receivedAt * 1_000).toISOString() }, data };
    return verified;
  }

  static executionInput(event: VerifiedWebhookEvent): WebhookEventInput {
    if (typeof event !== 'object' || event === null || !(#input in event) || !event.#input) {
      throw new WebhookError('INVALID_EVENT');
    }
    return structuredClone(event.#input);
  }
}
