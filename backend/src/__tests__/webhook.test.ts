import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { executeWebhookWorkflow, executeWorkflow } from '../engine/execution-engine';
import { executableWorkflowNodesSchema, webhookTriggerNodeSchema } from '../validators/workflow-graph.schema';
import {
  InMemoryWebhookDeliveryStore, webhookDeliveryRetentionSeconds, type WebhookDeliveryStore,
} from '../webhooks/webhook-delivery-store';
import { VerifiedWebhookEvent, type WebhookRequest } from '../webhooks/webhook-event';
import { WebhookError } from '../webhooks/webhook-error';
import {
  generateWebhookSigningSecret, maxWebhookBodyBytes, verifyWebhookSignature,
  type WebhookSignatureHeaders, type WebhookSigningKey, type WebhookVerificationOptions,
} from '../webhooks/webhook-signature';

const now = 1_800_000_000;
const webhookId = 'orders';
// Public fixture containing bytes 0x00 through 0x1f. Never use this key outside tests.
const key: WebhookSigningKey = {
  id: 'key-current', secretToken: 'nxwh_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8', activeFrom: now - 1_000,
};
const options = { webhookId, key, nowSeconds: now } satisfies WebhookVerificationOptions;
const body = Buffer.from('{ "type": "order.created", "data": {"text":"caf\u00e9","count":2} }\n');
// Independently calculated with Python hmac over the exact UTF-8 bytes above.
const vector = {
  signature: 'v1=c5c11516864c1126dd40c272ad8af0e6509f9fcd5f93d16d503828eb1cca7646',
  timestamp: String(now), keyId: key.id, deliveryId: 'delivery-1',
};

function sign(
  raw: Buffer, { signingKey = key, endpoint = webhookId, timestamp = now, deliveryId = vector.deliveryId } = {},
) {
  const canonical = Buffer.concat([Buffer.from(['nexora-webhook.v1', endpoint, signingKey.id, timestamp, deliveryId, ''].join('\n')), raw]);
  const tag = createHmac('sha256', Buffer.from(signingKey.secretToken.slice(5), 'base64url')).update(canonical).digest('hex');
  return { signature: 'v1=' + tag, timestamp: String(timestamp), deliveryId, keyId: signingKey.id };
}

function request(rawBody = body, signatureHeaders: WebhookSignatureHeaders = vector): WebhookRequest {
  return { method: 'POST', contentType: 'application/json', rawBody, signatureHeaders };
}

function failure(code: WebhookError['code']) {
  return (error: unknown) => error instanceof WebhookError && error.code === code;
}

test('verifies the independent HMAC vector without changing the original body bytes', () => {
  assert.deepEqual(sign(body), vector);
  const original = Buffer.from(body);
  assert.deepEqual(verifyWebhookSignature(body, vector, options), { deliveryId: vector.deliveryId, signedAt: now, receivedAt: now });
  assert.deepEqual(body, original);
});

test('rejects a missing, malformed, duplicate, unsupported, or incorrect signature', () => {
  const { signature: _omitted, ...missing } = vector;
  assert.throws(() => verifyWebhookSignature(body, missing, options), failure('MISSING_SIGNATURE'));
  for (const signature of ['', 'v1=short', 'v1=' + 'g'.repeat(64), vector.signature + '\n', [vector.signature, vector.signature]]) {
    assert.throws(() => verifyWebhookSignature(body, { ...vector, signature }, options), failure('MALFORMED_SIGNATURE'));
  }
  assert.throws(() => verifyWebhookSignature(body, { ...vector, signature: 'v2=' + 'a'.repeat(64) }, options), failure('UNSUPPORTED_VERSION'));
  assert.throws(() => verifyWebhookSignature(body, { ...vector, signature: 'v1=' + '0'.repeat(64) }, options), failure('INVALID_SIGNATURE'));
});

test('authenticates the body bytes, timestamp, delivery ID, key ID, and receiving webhook ID', () => {
  const reserialized = Buffer.from(JSON.stringify(JSON.parse(body.toString('utf8'))));
  const changedFields = [
    { ...vector, timestamp: String(now - 1) },
    { ...vector, deliveryId: 'different-delivery' },
  ];
  for (const fields of changedFields) {
    assert.throws(() => verifyWebhookSignature(body, fields, options), failure('INVALID_SIGNATURE'));
  }
  assert.throws(() => verifyWebhookSignature(reserialized, vector, options), failure('INVALID_SIGNATURE'));
  assert.throws(() => verifyWebhookSignature(body, vector, { ...options, webhookId: 'another-webhook' }), failure('INVALID_SIGNATURE'));
  const otherId = { ...key, id: 'other-key' };
  assert.throws(() => verifyWebhookSignature(body, { ...vector, keyId: otherId.id }, { ...options, key: otherId }), failure('INVALID_SIGNATURE'));
  const otherSecret = { ...key, secretToken: generateWebhookSigningSecret() };
  assert.throws(() => verifyWebhookSignature(body, vector, { ...options, key: otherSecret }), failure('INVALID_SIGNATURE'));
});

test('enforces a symmetric five-minute tolerance and supports a narrower configured window', () => {
  for (const delta of [-300, 300]) {
    const fields = sign(body, { timestamp: now + delta });
    assert.equal(verifyWebhookSignature(body, fields, options).signedAt, now + delta);
  }
  assert.throws(() => verifyWebhookSignature(body, sign(body, { timestamp: now - 301 }), options), failure('EXPIRED_TIMESTAMP'));
  assert.throws(() => verifyWebhookSignature(body, sign(body, { timestamp: now + 301 }), options), failure('FUTURE_TIMESTAMP'));
  assert.throws(() => verifyWebhookSignature(body, sign(body, { timestamp: now - 11 }), {
    ...options, toleranceSeconds: 10,
  }), failure('EXPIRED_TIMESTAMP'));
  assert.throws(() => verifyWebhookSignature(body, vector, { ...options, toleranceSeconds: 901 }), failure('INVALID_CONFIGURATION'));
});

test('rejects missing and noncanonical timestamps and delivery IDs', () => {
  const { timestamp: _timestamp, deliveryId: _deliveryId, ...base } = vector;
  for (const timestamp of ['', '01', '1.0', '1e8', ' 1800000000', '1800000000\n', '253402300800', ['1800000000']]) {
    assert.throws(() => verifyWebhookSignature(body, { ...vector, timestamp }, options), failure('INVALID_TIMESTAMP'));
  }
  assert.throws(() => verifyWebhookSignature(body, { ...base, deliveryId: vector.deliveryId }, options), failure('INVALID_TIMESTAMP'));
  for (const deliveryId of ['', 'a:b', 'bad\ndelivery', 'delivery-1\n', 'x'.repeat(65), ['delivery-1']]) {
    assert.throws(() => verifyWebhookSignature(body, { ...vector, deliveryId }, options), failure('INVALID_DELIVERY_ID'));
  }
  assert.throws(() => verifyWebhookSignature(body, { ...base, timestamp: vector.timestamp }, options), failure('INVALID_DELIVERY_ID'));
});

test('generates independent canonical secrets that verify signed requests', () => {
  const tokens = Array.from({ length: 32 }, () => generateWebhookSigningSecret());
  assert.equal(new Set(tokens).size, tokens.length);
  for (const secretToken of tokens) {
    assert.match(secretToken, /^nxwh_[A-Za-z0-9_-]{43}$/);
    const decoded = Buffer.from(secretToken.slice(5), 'base64url');
    assert.equal(decoded.byteLength, 32);
    assert.equal('nxwh_' + decoded.toString('base64url'), secretToken);
    const signingKey = { ...key, secretToken };
    assert.doesNotThrow(() => verifyWebhookSignature(body, sign(body, { signingKey }), { ...options, key: signingKey }));
  }
});

test('supports overlapping key rotation with exclusive expiry and immediate revocation', () => {
  const old = { ...key, verifyUntil: now + 60 };
  const next = { id: 'key-next', secretToken: generateWebhookSigningSecret(), activeFrom: now };
  const nextHeaders = sign(body, { signingKey: next });
  assert.doesNotThrow(() => verifyWebhookSignature(body, vector, { ...options, key: old, nowSeconds: now + 59 }));
  assert.doesNotThrow(() => verifyWebhookSignature(body, nextHeaders, { ...options, key: next }));
  for (const modified of [
    { ...options, key: old, nowSeconds: now + 60 },
    { ...options, key: { ...old, revokedAt: now } },
    { ...options, key: { ...key, activeFrom: now + 1 }, nowSeconds: now + 1 },
    { ...options, key: next, nowSeconds: now - 1 },
  ]) {
    const headers = modified.key.id === next.id ? nextHeaders : vector;
    assert.throws(() => verifyWebhookSignature(body, headers, modified), failure('INVALID_KEY'));
  }
  assert.throws(() => verifyWebhookSignature(body, vector, { webhookId, nowSeconds: now }), failure('INVALID_KEY'));
  assert.throws(() => verifyWebhookSignature(body, { ...vector, keyId: [key.id] }, options), failure('INVALID_KEY'));
  assert.throws(() => verifyWebhookSignature(body, vector, {
    ...options, key: { ...key, secretToken: key.secretToken.slice(0, -1) + '9' },
  }), failure('INVALID_KEY'));
});

test('validates POST, UTF-8 JSON media type, encoding, and the raw byte limit', async () => {
  const store = new InMemoryWebhookDeliveryStore();
  await assert.rejects(VerifiedWebhookEvent.accept({ ...request(), method: 'GET' }, options, store), failure('METHOD_NOT_ALLOWED'));
  for (const contentType of ['text/plain', 'application/example+json', 'application/json; charset=utf-16', ['application/json']]) {
    await assert.rejects(VerifiedWebhookEvent.accept({ ...request(), contentType }, options, store), failure('UNSUPPORTED_CONTENT_TYPE'));
  }
  await assert.rejects(VerifiedWebhookEvent.accept({ ...request(), contentEncoding: 'gzip' }, options, store), failure('UNSUPPORTED_CONTENT_TYPE'));
  const atLimit = Buffer.concat([body, Buffer.alloc(maxWebhookBodyBytes - body.length, ' ')]);
  const overLimit = Buffer.concat([atLimit, Buffer.from(' ')]);
  await assert.rejects(VerifiedWebhookEvent.accept(request(overLimit), options, store), failure('BODY_TOO_LARGE'));
  await assert.doesNotReject(VerifiedWebhookEvent.accept({
    ...request(atLimit, sign(atLimit)), contentType: 'Application/JSON; charset="UTF-8"', contentEncoding: 'identity',
  }, options, store));
});

test('rejects invalid UTF-8 and malformed JSON after authentication and before reservation', async () => {
  let claims = 0;
  const store: WebhookDeliveryStore = { async claim() { claims++; return 'claimed'; } };
  for (const raw of [Buffer.from('{"invalid":'), Buffer.from([0xc3, 0x28]), Buffer.from([0xef, 0xbb, 0xbf, ...body])]) {
    await assert.rejects(VerifiedWebhookEvent.accept(request(raw), options, store), failure('INVALID_SIGNATURE'));
    await assert.rejects(VerifiedWebhookEvent.accept(request(raw, sign(raw)), options, store), failure('INVALID_BODY'));
  }
  assert.equal(claims, 0);
  await assert.doesNotReject(VerifiedWebhookEvent.accept(request(), options, store));
  assert.equal(claims, 1);
});

test('rejects schema violations, unsafe JSON, and recognizable credentials without reserving a delivery', async () => {
  const store: WebhookDeliveryStore = { async claim() { assert.fail('Invalid events cannot claim an ID'); } };
  const nested = Array.from({ length: 25 }).reduce<unknown>(value => [value], 0);
  const cases = [
    '[]', '{"type":"order.created"}', '{"type":"invalid type","data":{}}',
    '{"type":"order.created","data":[]}', '{"type":"order.created","data":null}',
    '{"type":"order.created","data":{},"headers":{}}',
    '{"type":"order.created","data":{"nested":{"__proto__":null}}}',
    '{"type":"order.created","data":{"number":1e999}}',
    '{"type":"order.created","data":{"nested":[{"API_Key":"sample"}]}}',
    '{"type":"order.created","data":{"headers":{"Authorization":"sample"}}}',
    '{"type":"order.created","data":{"headers":{"X-Nexora-Key-Id":"sample"}}}',
    '{"type":"order.created","data":{"notes":"Bearer sample"}}',
    JSON.stringify({ type: 'order.created', data: { value: key.secretToken } }),
    JSON.stringify({ type: 'order.created', data: { value: vector.signature } }),
    JSON.stringify({ type: 'order.created', data: { nested } }),
  ];
  for (const value of cases) {
    const raw = Buffer.from(value);
    await assert.rejects(VerifiedWebhookEvent.accept(request(raw, sign(raw)), options, store), failure('INVALID_EVENT'));
  }
  const headers = sign(body, { deliveryId: key.secretToken });
  await assert.rejects(VerifiedWebhookEvent.accept(request(body, headers), options, store), failure('INVALID_EVENT'));
});

test('claims a verified delivery once, including concurrent attempts and retries after key rotation', async () => {
  const store = new InMemoryWebhookDeliveryStore();
  const claims = await Promise.allSettled([
    VerifiedWebhookEvent.accept(request(), options, store),
    VerifiedWebhookEvent.accept(request(), options, store),
  ]);
  assert.equal(claims.filter(result => result.status === 'fulfilled').length, 1);
  const duplicate = claims.find(result => result.status === 'rejected');
  assert.ok(duplicate?.status === 'rejected' && failure('DUPLICATE_DELIVERY')(duplicate.reason));
  const rotated = { ...key, id: 'rotated', secretToken: generateWebhookSigningSecret() };
  const retryAt = now + 600;
  const retry = request(body, sign(body, { signingKey: rotated, timestamp: retryAt }));
  await assert.rejects(VerifiedWebhookEvent.accept(retry, { ...options, key: rotated, nowSeconds: retryAt }, store), failure('DUPLICATE_DELIVERY'));
  const otherEndpoint = 'notifications';
  await assert.doesNotReject(VerifiedWebhookEvent.accept(request(body, sign(body, { endpoint: otherEndpoint })), {
    ...options, webhookId: otherEndpoint,
  }, store));
  const expiresAt = now + webhookDeliveryRetentionSeconds;
  await assert.doesNotReject(VerifiedWebhookEvent.accept(request(body, sign(body, { timestamp: expiresAt })), {
    ...options, nowSeconds: expiresAt,
  }, store));
});

test('fails closed when the deduplication adapter fails and omits adapter details', async () => {
  const unavailable: WebhookDeliveryStore = { async claim() { throw new Error('private storage detail'); } };
  await assert.rejects(VerifiedWebhookEvent.accept(request(), options, unavailable), (error: unknown) => {
    return failure('DELIVERY_STORE_UNAVAILABLE')(error) && !String(error).includes('private storage detail');
  });
});

const trigger = { id: 'source', type: 'webhookTrigger', position: { x: 0, y: 0 }, data: {} };
const manual = { ...trigger, id: 'manual', type: 'manualTrigger' };
const delay = { id: 'wait', type: 'delay', position: { x: 100, y: 0 }, data: { durationMs: 1 } };
const graph = { nodes: [delay, trigger], edges: [{ id: 'next', source: trigger.id, target: delay.id }] };

test('runs a verified event through the isolated webhook trigger and preserves data and safe metadata', async () => {
  const accepted = await VerifiedWebhookEvent.accept(request(), options, new InMemoryWebhookDeliveryStore());
  const expected = {
    event: { type: 'order.created', deliveryId: vector.deliveryId, receivedAt: new Date(now * 1_000).toISOString() },
    data: { text: 'caf\u00e9', count: 2 },
  };
  const copy = VerifiedWebhookEvent.executionInput(accepted);
  copy.data.text = 'tampered';
  const result = await executeWebhookWorkflow(graph, accepted);
  assert.equal(result.status, 'success');
  assert.deepEqual(result.output, expected);
  assert.deepEqual(result.nodes.map(node => [node.nodeId, node.nodeType, node.input]), [
    [trigger.id, 'webhookTrigger', expected], [delay.id, 'delay', expected],
  ]);
  assert.doesNotMatch(JSON.stringify(result), /nxwh_|v1=/);
  await assert.rejects(executeWebhookWorkflow(graph, {} as VerifiedWebhookEvent), failure('INVALID_EVENT'));
});

test('keeps the trigger outside manual runs, with or without HTTP opt-in', async () => {
  assert.equal(webhookTriggerNodeSchema.safeParse(trigger).success, true);
  assert.equal(webhookTriggerNodeSchema.safeParse({ ...trigger, data: { secret: 'fixture' } }).success, false);
  assert.equal(executableWorkflowNodesSchema.safeParse([trigger]).success, false);
  for (const enableHttpRequest of [false, true]) {
    const rejected = await executeWorkflow(graph, {}, { enableHttpRequest });
    assert.ok(rejected.status === 'failed' && rejected.error.code === 'INVALID_GRAPH');
    assert.deepEqual(rejected.nodes, []);
  }
  const result = await executeWorkflow({ nodes: [manual], edges: [] }, { text: 'manual input' });
  assert.equal(result.status, 'success');
  assert.deepEqual(result.output, { text: 'manual input' });
});

test('runs Mapping and Condition on a verified event and excludes HTTP anywhere in a webhook graph', async () => {
  const accepted = await VerifiedWebhookEvent.accept(request(), options, new InMemoryWebhookDeliveryStore());
  const mapping = { ...trigger, id: 'project', type: 'mapping', data: {
    mappings: [{ source: 'data.count', target: 'count' }], output: 'replace',
  } };
  const condition = { ...trigger, id: 'decide', type: 'condition', data: { field: 'count', operator: 'equals', value: 2 } };
  const skipped = { ...trigger, id: 'skipped', type: 'transform', data: { operation: 'uppercase' } };
  const branching = {
    nodes: [trigger, mapping, condition, delay, skipped],
    edges: [
      { id: 'project-input', source: trigger.id, target: mapping.id },
      { id: 'decide-count', source: mapping.id, target: condition.id },
      { id: 'yes', source: condition.id, target: delay.id, sourceHandle: 'true' },
      { id: 'no', source: condition.id, target: skipped.id, sourceHandle: 'false' },
    ],
  };
  const result = await executeWebhookWorkflow(branching, accepted);
  assert.equal(result.status, 'success');
  assert.deepEqual(result.output, { count: 2 });
  assert.deepEqual(result.nodes.map(node => node.nodeId), [trigger.id, mapping.id, condition.id, delay.id]);
  const rejected = await executeWebhookWorkflow({ ...branching, nodes: [trigger, mapping, condition, delay,
    { ...skipped, type: 'httpRequest', data: { method: 'GET', url: 'https://example.test/' } },
  ] }, accepted);
  assert.ok(rejected.status === 'failed' && rejected.error.code === 'INVALID_GRAPH');
  assert.deepEqual(rejected.nodes, []);
});

test('rejects mixed triggers, multiple webhooks, and nonlinear graphs before execution', async () => {
  const accepted = await VerifiedWebhookEvent.accept(request(), options, new InMemoryWebhookDeliveryStore());
  for (const nodes of [[trigger, manual], [trigger, { ...trigger, id: 'other' }], [manual]]) {
    const report = await executeWebhookWorkflow({ nodes, edges: [] }, accepted);
    assert.ok(report.status === 'failed' && report.error.code === 'INVALID_GRAPH');
    assert.equal(report.error.issues[0]?.code, 'TRIGGER_COUNT');
    assert.deepEqual(report.nodes, []);
  }
  const nonlinear = await executeWebhookWorkflow({ ...graph, edges: [
    ...graph.edges, { id: 'back', source: delay.id, target: trigger.id },
  ] }, accepted);
  assert.ok(nonlinear.status === 'failed' && nonlinear.error.code === 'INVALID_GRAPH');
  assert.equal(nonlinear.error.issues[0]?.code, 'CYCLE');
});

test('applies the five-second webhook execution deadline', { timeout: 8_000 }, async () => {
  const accepted = await VerifiedWebhookEvent.accept(request(), options, new InMemoryWebhookDeliveryStore());
  const report = await executeWebhookWorkflow({
    ...graph, nodes: [trigger, { ...delay, data: { durationMs: 60_000 } }],
  }, accepted);
  assert.ok(report.status === 'cancelled' && report.error.code === 'TIMEOUT');
  assert.deepEqual(report.nodes.map(node => node.status), ['success', 'cancelled']);
});
