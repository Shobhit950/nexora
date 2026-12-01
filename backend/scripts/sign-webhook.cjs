const { createHmac, randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');

async function main() {
  const [address, keyId, filename, deliveryId = randomUUID()] = process.argv.slice(2);
  const secret = process.env.NEXORA_WEBHOOK_SECRET;
  const target = address && URL.parse(address);
  const webhookId = target?.pathname.match(/^\/api\/webhooks\/([0-9a-f-]{36})$/)?.[1];
  const identifier = /^[A-Za-z0-9_-]{1,64}$/;
  if (!target || !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) ||
      !['http:', 'https:'].includes(target.protocol) || target.search || target.hash || target.username || target.password ||
      !webhookId || !keyId || !identifier.test(keyId) || !identifier.test(deliveryId) || !filename ||
      !secret || !/^nxwh_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(secret)) {
    throw new Error('Set NEXORA_WEBHOOK_SECRET and run: node scripts/sign-webhook.cjs <loopback webhook URL> <key ID> <JSON file> [delivery ID]');
  }
  const body = await readFile(filename);
  if (body.length > 65536) throw new Error('Payload exceeds 65,536 bytes.');
  const timestamp = String(Math.floor(Date.now() / 1000));
  const prefix = ['nexora-webhook.v1', webhookId, keyId, timestamp, deliveryId, ''].join('\n');
  const signature = 'v1=' + createHmac('sha256', Buffer.from(secret.slice(5), 'base64url'))
    .update(prefix, 'ascii').update(body).digest('hex');
  const response = await fetch(target, {
    method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: {
      'Content-Type': 'application/json', 'X-Nexora-Key-Id': keyId, 'X-Nexora-Timestamp': timestamp,
      'X-Nexora-Delivery-Id': deliveryId, 'X-Nexora-Signature': signature,
    },
  });
  console.log('Delivery', deliveryId, 'HTTP', response.status, await response.text());
  if (!response.ok) process.exitCode = 1;
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
