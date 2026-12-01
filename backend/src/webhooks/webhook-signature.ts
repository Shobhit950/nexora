import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { WebhookError } from './webhook-error';

export const maxWebhookBodyBytes = 64 * 1024;
export const defaultWebhookToleranceSeconds = 300;
export const webhookIdentifierPattern = /^[A-Za-z0-9_-]{1,64}$/;

type Header = string | readonly string[];

export type WebhookSignatureHeaders = {
  signature?: Header;
  timestamp?: Header;
  deliveryId?: Header;
  keyId?: Header;
};

export type WebhookSigningKey = {
  id: string;
  secretToken: string;
  /** Unix seconds. An overlapping old key may verify until verifyUntil. */
  activeFrom: number;
  verifyUntil?: number;
  /** A recorded revocation takes effect at this time, regardless of the signed timestamp. */
  revokedAt?: number;
};

export type WebhookVerificationOptions = {
  webhookId: string;
  key?: WebhookSigningKey;
  nowSeconds?: number;
  toleranceSeconds?: number;
};

export function generateWebhookSigningSecret(): string {
  return 'nxwh_' + randomBytes(32).toString('base64url');
}

export function checkWebhookBodySize(body: Buffer): void {
  if (body.byteLength > maxWebhookBodyBytes) throw new WebhookError('BODY_TOO_LARGE');
}

function validSeconds(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= 253_402_300_799;
}

function verificationKey(
  key: WebhookSigningKey | undefined, keyId: Header | undefined, signedAt: number, now: number,
): Buffer {
  if (!key || typeof keyId !== 'string' || !webhookIdentifierPattern.test(keyId) || key.id !== keyId ||
      !validSeconds(key.activeFrom) || signedAt < key.activeFrom || now < key.activeFrom ||
      (key.verifyUntil !== undefined && (!validSeconds(key.verifyUntil) || now >= key.verifyUntil)) ||
      (key.revokedAt !== undefined && (!validSeconds(key.revokedAt) || now >= key.revokedAt))) {
    throw new WebhookError('INVALID_KEY');
  }
  // A 32-byte base64url token has 43 characters and four data bits in the final character.
  if (!/^nxwh_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(key.secretToken)) {
    throw new WebhookError('INVALID_KEY');
  }
  return Buffer.from(key.secretToken.slice(5), 'base64url');
}

/** Verifies the raw bytes. Only the request adapter should supply a clock override. */
export function verifyWebhookSignature(
  body: Buffer,
  headers: WebhookSignatureHeaders,
  { webhookId, key, nowSeconds = Math.floor(Date.now() / 1_000), toleranceSeconds = defaultWebhookToleranceSeconds }: WebhookVerificationOptions,
) {
  checkWebhookBodySize(body);
  if (!webhookIdentifierPattern.test(webhookId) || !validSeconds(nowSeconds) ||
      !Number.isInteger(toleranceSeconds) || toleranceSeconds < 1 || toleranceSeconds > 900) {
    throw new WebhookError('INVALID_CONFIGURATION');
  }

  const { signature, timestamp, deliveryId, keyId } = headers;
  if (signature === undefined) throw new WebhookError('MISSING_SIGNATURE');
  if (typeof signature !== 'string') throw new WebhookError('MALFORMED_SIGNATURE');
  const version = /^(v[0-9]{1,3})=/.exec(signature)?.[1];
  if (version && version !== 'v1') throw new WebhookError('UNSUPPORTED_VERSION');
  if (!/^v1=[0-9a-f]{64}$/.test(signature)) throw new WebhookError('MALFORMED_SIGNATURE');

  if (typeof timestamp !== 'string' || !/^(?:0|[1-9][0-9]{0,11})$/.test(timestamp)) {
    throw new WebhookError('INVALID_TIMESTAMP');
  }
  const signedAt = Number(timestamp);
  if (!validSeconds(signedAt)) throw new WebhookError('INVALID_TIMESTAMP');
  if (signedAt < nowSeconds - toleranceSeconds) throw new WebhookError('EXPIRED_TIMESTAMP');
  if (signedAt > nowSeconds + toleranceSeconds) throw new WebhookError('FUTURE_TIMESTAMP');
  if (typeof deliveryId !== 'string' || !webhookIdentifierPattern.test(deliveryId)) {
    throw new WebhookError('INVALID_DELIVERY_ID');
  }

  const secret = verificationKey(key, keyId, signedAt, nowSeconds);
  const prefix = `nexora-webhook.v1\n${webhookId}\n${keyId}\n${timestamp}\n${deliveryId}\n`;
  const expected = createHmac('sha256', secret).update(prefix, 'ascii').update(body).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature.slice(3), 'hex'))) {
    throw new WebhookError('INVALID_SIGNATURE');
  }
  return { deliveryId, signedAt, receivedAt: nowSeconds };
}
