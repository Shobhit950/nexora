# Nexora Webhook Trigger

A webhook is an incoming HTTP event from another application. It starts a Nexora workflow. The HTTP Request node goes in the other direction. It sends a request from a workflow that is already running.

Phase 5B Part 2 connects verified events to saved workflows and PostgreSQL execution history. Manage each workflow's webhook from its Webhook Trigger settings or the authenticated registration API.

## Nexora signing protocol

The receiver accepts `POST /api/webhooks/:webhookId` with `Content-Type: application/json` and optional `charset=utf-8`. The body must be uncompressed UTF-8 JSON without a byte order mark and at most 65,536 bytes. The sender generates signatures using Nexora's protocol. GitHub, Stripe, and other providers require their own adapters.

| Header | Value |
| --- | --- |
| `X-Nexora-Key-Id` | ID of the signing key registered for this webhook. |
| `X-Nexora-Timestamp` | Unix time in whole seconds as unsigned decimal ASCII, with no leading zeros unless the value is zero. |
| `X-Nexora-Delivery-Id` | ID for the logical event delivery. Reuse it across retries. |
| `X-Nexora-Signature` | `v1=` followed by exactly 64 lowercase hexadecimal digits. |

The webhook ID, key ID, and delivery ID each use 1 to 64 characters from `A–Z`, `a–z`, `0–9`, underscore, and hyphen. ID comparisons are case-sensitive. Send each header exactly once.

The HMAC message is the ASCII prefix below, including the final line feed, immediately followed by the exact transmitted body bytes. Each line separator is a single LF byte `0x0a`. The placeholders are replaced with their values, without brackets.

```text
nexora-webhook.v1\n<webhookId>\n<keyId>\n<timestamp>\n<deliveryId>\n<raw body bytes>
```

To sign, remove the `nxwh_` prefix from the secret token and decode the remaining 43 unpadded base64url characters to 32 key bytes. Compute HMAC-SHA256 with those bytes and the message above. Encode the digest as lowercase hex and prepend `v1=`. Sign the bytes you will transmit. Whitespace, Unicode encoding, and trailing newlines in the JSON body affect the signature.

The receiver accepts signed timestamps within 300 seconds of its clock in either direction, including the boundary. It retrieves the key by the registration and key IDs. The verifier checks the key's lifecycle and compares the digest with Node's `timingSafeEqual`. Unknown or disabled registrations, unavailable keys, invalid signatures, and rejected timestamps share a generic HTTP 401 response.

## Signing keys

`generateWebhookSigningSecret()` uses Node's cryptographic random generator to produce 32 bytes. Tokens use the `nxwh_` prefix and canonical unpadded base64url encoding. Assign each new key a separate ID scoped to its webhook registration.

`WebhookSigningKey` models the activation time in Unix seconds. Both signed time and receipt time must be at or after `activeFrom`. During rotation, the old and new keys can overlap. Set the old key's `verifyUntil` to an exclusive receipt cutoff. Setting `revokedAt` invalidates a key for all receipts at or after that time, including previously signed requests.

The application stores each secret in PostgreSQL using AES-256-GCM with a fresh 12-byte nonce and authenticated registration/key IDs. Set `WEBHOOK_ENCRYPTION_KEY` to the canonical base64 encoding of 32 random bytes in the backend environment. Keep this key stable across restarts and backed up securely. Master-key re-encryption and rollover are outside this phase. Create and rotate responses reveal a new sender token once and use `Cache-Control: no-store`.

## Event input and execution

The sender sends a strict object with a type and a JSON object as data.

```json
{
  "type": "order.created",
  "data": { "orderId": "ord_123", "itemCount": 2 }
}
```

The event type starts with an ASCII letter, may also contain digits, dots, underscores, and hyphens, and is at most 64 characters. After verification, Zod checks the envelope and the shared workflow JSON validator checks the data. Non-finite numbers, prototype-related keys, excessive nesting, credential fields, recognizable credential strings, and Nexora signing tokens are rejected. The event sent to the engine has this shape.

```json
{
  "event": {
    "type": "order.created",
    "deliveryId": "delivery-123",
    "receivedAt": "2026-12-01T06:00:00.000Z"
  },
  "data": { "orderId": "ord_123", "itemCount": 2 }
}
```

`receivedAt` comes from the receiver's clock. The signature, signing key, and request headers stay outside the event. Each registration requires one exact event type, a raw body byte limit, and an exact set of required scalar fields. The field types are `string`, `number`, `boolean`, and `null`. Applications must send secret-free event data because arbitrary strings cannot reliably be identified as secrets.

`VerifiedWebhookEvent.accept` verifies the raw body, parses it, applies the registration policy, and reserves the delivery before issuing an event. `executeWebhookWorkflow` runs the saved owner-scoped graph through one webhook trigger with empty configuration and the normal five-second deadline. Webhook mode supports Delay and Transform. Transform still expects a top-level `text` field, so use Delay for this phase’s demo. HTTP Request nodes are disabled in webhook mode. The authenticated Run Workflow API handles Manual Trigger graphs.

## Replay protection and retries

[Send Email](WORKFLOW_EXECUTION_API.md#send-email) can run after a verified webhook under the same five-second deadline. In live mode the server must approve each possible recipient through `EMAIL_WEBHOOK_RECIPIENTS`. Test mode uses `EMAIL_TEST_RECIPIENTS`.

PostgreSQL atomically claims the pair of webhook ID and delivery ID before execution. The claim expires 24 hours after first acceptance and survives backend restarts. For an authenticated retry, reuse the delivery ID and sign the exact request bytes with a fresh timestamp and a usable key.

| Outcome | HTTP response and retry policy |
| --- | --- |
| Completed successfully | `200` with status and execution ID. |
| Duplicate claim | `202` with `{"status":"duplicate"}`. Applies to in-flight, completed, and abandoned claims. |
| Node failure or invalid saved graph | `422`. A completed failed run includes its execution ID. An invalid graph records a rejected delivery without execution history. |
| Workflow deadline | `504` with cancelled status and the saved execution ID. |
| Invalid authentication | Generic `401`. |
| Invalid media, event, or size | `415`, `400`, or `413`. The global raw limit is 64 KiB. |
| Rate limited | `429` with `Retry-After: 60`. |
| Storage unavailable | `503`. If a claim already committed, retries with the same ID remain duplicates. Inspect history before choosing a new ID. |

Execution runs outside database transactions. History and the delivery's final state commit together. A process crash or failed final commit can leave a claimed delivery. This is bounded replay suppression, with no exactly-once guarantee or automatic recovery. A sender disconnect, rotation, or deactivation after a claim does not interrupt accepted work. Rotation defaults to immediate replacement and permits up to five minutes of old-key overlap. Revocation takes effect for subsequent claims.

Expired claims can be replaced on demand for their delivery ID. Operators may prune expired rows in bounded batches using `expires_at`; this leaves execution history intact. Registration and workflow deletion cascade through keys and claims. Workflow deletion retains execution history under its existing policy.

The receiver has bounded per-process limits of 120 requests per socket address per minute, 30 verified events per registration per minute, and 32 concurrent processing requests. It does not trust forwarded source headers. Behind a proxy, configure independent edge rate limits and request timeouts. Terminate external traffic with HTTPS, restrict direct backend access, and protect the database and encryption-key backups. These controls are an MVP for local verification.

## Registration and local signing

Management endpoints require Bearer authentication. `POST /api/webhook-registrations` takes `workflowId`, `eventType`, `fields`, and `maxBodyBytes` and creates a disabled registration. Use GET to list or read safe metadata, PATCH with `{"enabled":true}` to enable after the saved graph passes webhook execution validation, and DELETE to remove the registration. POST `/:id/keys` with `{"overlapSeconds":0}` rotates the signing key. DELETE `/:id/keys/:keyId` revokes a key.

1. From the `backend` directory, apply migrations with `npm.cmd run db:migrate`. Set a stable `WEBHOOK_ENCRYPTION_KEY` in `backend/.env` or the server environment. Generate one locally with `node -p "require('node:crypto').randomBytes(32).toString('base64')"` and keep it private. Start the API and frontend locally.
2. Save **Webhook Trigger → Delay**. Select the trigger, register `demo.received` with `{"message":"string"}`, copy the one-time signing secret and key ID, then select **Enable**.
3. In a second PowerShell terminal under `backend`, run the following with your registration ID and key ID.

```powershell
Set-Content -Encoding ASCII .\event.json '{"type":"demo.received","data":{"message":"hello"}}'
$webhookUrl = Read-Host 'Webhook URL on loopback'
$keyId = Read-Host 'Signing key ID'
$env:NEXORA_WEBHOOK_SECRET = [System.Net.NetworkCredential]::new('', (Read-Host 'Signing secret' -AsSecureString)).Password
node .\scripts\sign-webhook.cjs $webhookUrl $keyId .\event.json demo-1
node .\scripts\sign-webhook.cjs $webhookUrl $keyId .\event.json demo-1
Remove-Item Env:NEXORA_WEBHOOK_SECRET
```

The first call should return `200` with an execution ID, and the second should return `202`. Open **Executions** to confirm redaction and **Dashboard** to confirm the new run. The helper sends the file’s original bytes and accepts loopback URLs only.

## Offline tests

From the `backend` directory in PowerShell:

```powershell
npm.cmd run build
node --test dist/__tests__/webhook.test.js
npm.cmd test
```

The focused suite uses an independently calculated HMAC test vector, in-memory delivery claims, and an isolated workflow. The offline suite also covers existing manual runs, execution history, and HTTP Request security. Run `npm.cmd run test:integration` against the migrated local PostgreSQL database for the real webhook, CLI, concurrency, and history checks.
