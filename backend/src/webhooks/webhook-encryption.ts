import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export function webhookEncryptionKey() {
  return readEncryptionKey(process.env.WEBHOOK_ENCRYPTION_KEY);
}

export function readEncryptionKey(config: string | undefined) {
  if (!config || !/^[A-Za-z0-9+/]{43}=$/.test(config)) return undefined;
  const key = Buffer.from(config, 'base64');
  return key.length === 32 && key.toString('base64') === config ? key : undefined;
}

const aad = (webhookId: string, keyId: string) => Buffer.from('nexora-webhook-key.v1:' + webhookId + ':' + keyId);

export function encryptWebhookSecret(secret: string, key: Buffer, webhookId: string, keyId: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(webhookId, keyId));
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
}

export function decryptWebhookSecret(value: string, key: Buffer, webhookId: string, keyId: string) {
  const [version, iv, tag, ciphertext, extra] = value.split('.');
  if (version !== 'v1' || !iv || !tag || !ciphertext || extra !== undefined) throw new Error('Invalid encrypted signing key');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), { authTagLength: 16 });
  decipher.setAAD(aad(webhookId, keyId));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8');
}
