# Nexora Webhook Trigger

A webhook is an incoming HTTP event from another application. It starts a Nexora workflow. The HTTP Request node goes in the other direction. It sends a request from a workflow that is already running.

Phase 5B Part 1 provides signature verification, event validation, a delivery store contract, and an isolated engine runner. The public route, webhook registration, and persistent delivery store are pending.

## Nexora signing protocol

The planned receiver accepts `POST /api/webhooks/:webhookId` with `Content-Type: application/json` and optional `charset=utf-8`. The body must be uncompressed UTF-8 JSON without a byte order mark and at most 65,536 bytes. The sender generates signatures using Nexora's protocol. GitHub, Stripe, and other providers require their own adapters.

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

The receiver validates the header formats and accepts a signed timestamp within 300 seconds of its clock in either direction, including the boundary. Trusted server configuration may set a window from 1 to 900 seconds. The future handler retrieves the key by webhook ID and key ID. The verifier checks the key's lifecycle and compares the digest with Node's `timingSafeEqual` on equal-length buffers. A public handler should use a generic authentication failure response for unknown registrations, unavailable keys, invalid signatures, and rejected timestamps. The detailed error codes are for internal handling and offline tests.

## Signing keys

`generateWebhookSigningSecret()` uses Node's cryptographic random generator to produce 32 bytes. Tokens use the `nxwh_` prefix and canonical unpadded base64url encoding. Assign each new key a separate ID scoped to its webhook registration.

`WebhookSigningKey` models the activation time in Unix seconds. Both signed time and receipt time must be at or after `activeFrom`. During rotation, the old and new keys can overlap. Set the old key's `verifyUntil` to an exclusive receipt cutoff. Setting `revokedAt` invalidates a key for all receipts at or after that time, including previously signed requests.

For production, store the secret in an encrypted server-side table or a secrets manager. HMAC verification needs the original signing key bytes. A one-way hash alone cannot verify a sender's HMAC. Keep secret tokens out of workflow node data, execution reports, and logs. Expose new tokens only through an authorized provisioning flow.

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

`receivedAt` comes from the receiver's clock. The signature, signing key, and request headers stay outside the event. Credential detection is a guardrail. Applications must send secret-free event data, since arbitrary strings cannot reliably be identified as secrets. Before public activation, define and enforce approved event data fields for each registration or adapter.

`VerifiedWebhookEvent.accept` verifies the raw body, parses it, and reserves the delivery before issuing an event. `executeWebhookWorkflow` runs an accepted event through one webhook trigger with empty configuration, then follows the existing linear graph rules. It passes the event and data object through unchanged and uses the normal execution report and five-second deadline. Webhook mode currently supports the trigger and the existing delay and text transform nodes. The transform still expects a top-level `text` field, so a later mapping step is needed to transform nested event data. The saved workflow schema and authenticated Run Workflow API continue to accept their existing node set.

## Replay protection and retries

The signed timestamp limits when an individual signed request can be accepted. A replay inside that window still has a valid HMAC. The delivery store makes a separate atomic claim on the pair of webhook ID and delivery ID, before any execution. The claim expires 24 hours after first acceptance. An authenticated retry within that period receives the existing delivery outcome once a production handler is available. A retry outside the timestamp window must use a fresh signature and timestamp while keeping the delivery ID. Key rotation also keeps the same delivery ID.

An in-memory store tests concurrent claims, duplicate delivery, and expiry in a single process. It loses data on restart and does not coordinate across servers. Production needs a durable shared store with atomic uniqueness on `(webhook_id, delivery_id)`, an expiry policy, and a recorded delivery state. The reservation stays claimed on failures in Part 1. Before enabling production retries, decide how to recover abandoned claims and distinguish retryable failures from accepted deliveries. The sender may deliver an event more than once. The receiver should acknowledge recognized duplicates without rerunning completed work.

## Part 2 endpoint plan

1. Look up the registered webhook and confirm it is active. Resolve its owner and workflow association on the server.
2. Retrieve the selected verification key securely. Authenticate the request with the webhook signature. Browser JWT authentication continues to protect webhook management and the existing workflow APIs.
3. Enforce the streaming byte limit and reject unsupported encodings and duplicate headers. Preserve the raw bytes before JSON middleware, then verify the HMAC, validate the event, and claim the delivery in the shared store.
4. Resolve the saved graph using both workflow ID and owner ID. Run it under the applicable execution deadline, then record redacted execution history and the delivery outcome.
5. Return a small acknowledgment and a safe identifier. Apply per-registration and source rate limits, publish only over HTTPS, and log safe outcomes without bodies, secrets, signatures, or authentication headers.

Part 2 needs database-backed registrations, key lifecycle management, and atomic delivery storage, followed by ownership, rotation, and retry tests in PostgreSQL. Public HTTPS exposure follows those checks.

## Offline tests

From the `backend` directory in PowerShell:

```powershell
npm.cmd run build
node --test dist/__tests__/webhook.test.js
npm.cmd test
```

The focused suite uses an independently calculated HMAC test vector, in-memory delivery claims, and an isolated workflow. The full suite also checks the real router with mocked workflow lookups, existing manual workflows, execution history mapping, and the HTTP Request executor. Both commands run without PostgreSQL or Docker.
