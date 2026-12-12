# Tally Forms → Nexora

Tally sends signed `FORM_RESPONSE` events directly to Nexora through a restricted HTTPS tunnel. In this example, Webhook Trigger runs Save Lead and Condition, then routes to Send Slack Message or Delay. Both branches save a lead. The webhook registration fixes the provider and verified form ID. [Tally webhook documentation](https://tally.so/help/webhooks)

## Backend setup

Use a development PostgreSQL database. Set `DATABASE_URL` and `JWT_ACCESS_SECRET` as for the regular backend. Set `WEBHOOK_ENCRYPTION_KEY` to a stable, padded base64 encoding of 32 random bytes. Set `SLACK_WEBHOOK_ENCRYPTION_KEY` to a separate stable key in the same format if testing Slack. Existing Nexora webhook registrations require their original encryption key. Tally's signing secret is set per registration in the editor and in Tally.

From the repository root, apply the migrations and then start the backend in the same terminal. Run the frontend in a second terminal.

```powershell
cd backend
npm.cmd run db:migrate
npm.cmd run dev
```

```powershell
cd frontend
npm.cmd run dev
```

`0008_add_tally_webhook_provider` adds the provider enum and nullable Tally configuration. Existing rows default to `nexora`. Existing keys and delivery records are preserved. Tally secrets are stored as authenticated ciphertext in the existing signing-key table.

## Create and configure the workflow

1. Use a test form with required text, email, and **Number** questions. Publish it and take the form ID from its URL.
2. Sign in to Nexora. For the True branch, configure the intended test channel under **Integrations → Slack** using the same account that owns the workflow.
3. Create and save **Webhook Trigger → Save Lead → Condition**. Connect **True → Send Slack Message** and **False → Delay**, with a delay of `10` ms.
4. In Save Lead, set the name, email, and budget paths to `data.name`, `data.email`, and `data.budget`. Use the following Condition and Slack message.

```json
{"field":"data.budget","operator":"greaterThan","value":50000}
```

```text
New high-value lead received!
Name: {{data.name}}
Email: {{data.email}}
Budget: INR {{data.budget}}
```

5. Select **Webhook Trigger → Tally Forms**. Enter the form ID and a unique signing secret. Use a password manager to generate a random secret of at least 32 characters. Nexora accepts 16–256 characters without surrounding spaces or control characters.
6. Map **Name**, **Email**, and **Budget** to three distinct questions. Prefer the `key` value on the corresponding object in `data.fields` from a test event. Alternatively, use **Exact label** with unique, case-sensitive labels. For a form with the labels **Full Name**, **Email Address**, and **Project Budget (INR)**, enter those labels exactly. Renaming a label breaks a label-based mapping. Budget must arrive as a JSON number.
7. Click **Register webhook**. The registration starts disabled. Leave the body limit at `16384` for a simple form. Increase it if the full Tally request is larger, up to `65536` bytes. Even unmapped fields count toward that limit.
8. Start the restricted tunnel below. Paste its HTTPS origin into **Public HTTPS origin** and copy the generated receiver URL. In Tally, open the published form's **Integrations → Webhooks**, add the full URL, and enter the same value under **Add a signing secret**. Save the Tally setup, then click **Enable** in Nexora.

To replace a secret or edit Tally mappings, disable the Nexora registration, save the changes, update Tally as needed, and re-enable the registration. The existing receiver URL and delivery claims are preserved. To switch providers, explicitly delete the old registration and create a new one with a new URL.

## Restricted ngrok setup

From the repository root, start the local proxy with the registration UUID from the receiver path. Keep this terminal open.

```powershell
$env:NEXORA_TALLY_REGISTRATION_ID = '<WEBHOOK_REGISTRATION_UUID>'
node backend/scripts/tally-tunnel.cjs
```

The proxy binds to loopback port 8011 and forwards only `POST /api/webhooks/<WEBHOOK_REGISTRATION_UUID>` to the local backend. It forwards the original request bytes and signature, discards unrelated request headers, and rejects other paths or methods. Run ngrok in a separate terminal after authenticating the agent.

```powershell
ngrok http 127.0.0.1:8011 --inspect=false
```

Use the HTTPS origin from ngrok. The expected public URL is `https://<NGROK_HOST>/api/webhooks/<WEBHOOK_REGISTRATION_UUID>`. Tunnel port 8011 only. A request to the proxy's `/api/health` returns 404. Disable or close the tunnel when the demo ends. Avoid traffic capture and inspect dashboards that retain form request bodies. [ngrok CLI reference](https://ngrok.com/docs/gateway/agent/cli)

## Verify the live form and deduplication

1. Submit test lead data with a budget of `75000`. Tally should receive `200`. Check **Executions** for a successful **Webhook** run with **Save Lead**, **Condition = true**, and **Send Slack Message**. Verify the message in the test Slack channel.
2. Submit again with `50000` or a lower budget. The run should show **Condition = false** and **Delay**. It should have no Slack step.
3. To test a duplicate deterministically without publishing another live form submission, run the script below against the local proxy. Set `NEXORA_TALLY_SIGNING_SECRET` in that terminal using your normal secret manager. Edit the fixture's form ID, selectors, and labels to match the test registration. This sample sends budget `1` and prints only HTTP statuses.

```powershell
$env:NEXORA_TALLY_REGISTRATION_ID = '<WEBHOOK_REGISTRATION_UUID>'
$env:NEXORA_TALLY_FORM_ID = '<TALLY_FORM_ID>'
@'
const { createHmac, randomUUID } = require('node:crypto');
async function verify() {
  const { NEXORA_TALLY_REGISTRATION_ID: id, NEXORA_TALLY_FORM_ID: formId,
    NEXORA_TALLY_SIGNING_SECRET: secret } = process.env;
  if (!id || !formId || !secret) throw new Error('Set the Tally test environment variables.');
  const data = { formId, submissionId: randomUUID(), fields: [
    { key: 'question_Name', label: 'Full Name', value: 'Demo Lead' },
    { key: 'question_Email', label: 'Email Address', value: 'demo@example.test' },
    { key: 'question_Budget', label: 'Project Budget (INR)', value: 1 },
  ] };
  const body = JSON.stringify({ eventType: 'FORM_RESPONSE', data });
  const signature = createHmac('sha256', secret).update(body).digest('base64');
  const url = 'http://127.0.0.1:8011/api/webhooks/' + id;
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetch(url, { method: 'POST', body, headers: {
      'Content-Type': 'application/json', 'Tally-Signature': signature,
    } });
    console.log('HTTP', response.status);
    await response.arrayBuffer();
  }
}
verify().catch(() => { process.exitCode = 1; console.error('Local signed delivery failed.'); });
'@ | node
```

Expect `200` then `202` and one webhook execution. Execution history stores statuses, timings and condition results alongside redacted payload summaries. Raw Tally data, signed submission URLs, response values and signatures are absent from history. Save Lead stores the normalized lead data, and the Slack step sends the configured text to the test channel.

## Delivery behavior and troubleshooting

- Tally documents a 10-second response requirement and five retries with successive waits of 5 minutes, 30 minutes, 1 hour, 6 hours and 1 day. Nexora's 48-hour Tally claim covers that schedule. The claim is scoped to the registration and a hash of the authenticated form ID and submission ID. A duplicate returns `202` after finding a durable claim, even if the original run is pending, failed, or cancelled. It does not rerun the workflow. Claims expire and do not provide exactly-once delivery guarantees. [Tally retry schedule](https://tally.so/help/webhooks)
- Execution is synchronous with a five-second engine deadline. The receiver targets a nine-second response deadline for identified Tally requests, and the restricted proxy caps the forwarded request at 9.5 seconds. Slow uploads, database access, history writes, load, or a tunnel can still cause Tally to time out. An already claimed run can finish or write history after a timeout response. An earlier Save Lead or Slack effect can persist after a later failure. A successful response follows a committed claim for duplicates or completed, recorded execution for a new delivery.
- `401` generally means disabled registration, missing or invalid `Tally-Signature`, or an incorrect signing secret. Tally uses HMAC-SHA256 over the parsed request reserialized as JSON and encodes it as Base64. The signature does not contain a signed timestamp. Once the claim expires, someone who obtains a valid signed request can replay it. Keep secrets and signed requests private and use a distinct secret for each registration.
- `400` generally means a form ID mismatch, unsupported event, invalid or ambiguous mapping, nonnumeric budget, or a per-registration body limit violation. Use a Tally Number block and verify exact keys or labels. `413` is the global 64 KiB limit.
- `422` or `504` after a claim can represent a failed or cancelled run. Check **Executions** and the returned execution ID, when present, before any manual resend. `429` indicates a rate or concurrency limit. `503` can mean the encryption configuration or database is unavailable. Check the backend configuration and migration status without printing secrets.
