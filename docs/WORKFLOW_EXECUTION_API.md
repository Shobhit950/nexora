# Run a saved workflow

`POST /api/workflows/:id/run` runs a saved workflow synchronously. Send a Bearer access token from `POST /api/auth/login` and a JSON body with one field, `input`.

```json
{
  "input": {
    "text": "hello nexora",
    "metadata": { "source": "postman" }
  }
}
```

The API accepts uncompressed JSON bodies up to 16 KiB and limits nesting within `input` to 24 levels. Only JSON-compatible values and safe object keys are allowed. Text Transform reads a string at `text` from the current workflow value. Mapping can produce that field from another path. The runner gets its user identity from the JWT and its graph from PostgreSQL.

The lookup matches the workflow UUID and authenticated user UUID in the same PostgreSQL query. The engine receives the saved JSONB nodes and edges after the lookup completes. It validates the graph and runs the selected nodes in edge order. Draft status is compatible with manual execution. The engine runs outside the transaction used to save history. See [Mapping](DYNAMIC_DATA_MAPPING.md) and [Condition branching](BRANCHING_GRAPH_PLANNER.md) for the node settings and branch rules.

## Response

An execution report includes `workflowId`, `workflowName`, `status`, `startedAt`, `finishedAt`, `durationMs`, `output`, and an ordered `nodes` array. Overall and per-node statuses are `success`, `failed`, or `cancelled`. Timestamps are UTC ISO 8601 strings. A failed or cancelled report has a null final output and an `error` with a stable code and message. Node results include input and timing, plus output on success or an error on failure.

A successful Condition step also includes `conditionDecision` with `nodeId`, boolean `result`, `branch` (`"true"` or `"false"`), and `selectedEdge`. The edge has `edgeId` and `targetNodeId`, or is null when the selected output ends the workflow. This metadata is available in partial reports if a later step fails or is cancelled. Mapping and Condition failures use `NODE_EXECUTION_FAILED` with a safe message.

The report includes `executionId` after its history record commits. Pre-execution validation failures are excluded from history. If a timeout report cannot be saved, the HTTP 504 response includes `historyError` alongside the partial report.

| HTTP status | Meaning |
| --- | --- |
| `200` | Execution succeeded. If a cancellation can still be reported to the caller, the report has status `cancelled`. |
| `400` | Invalid UUID, malformed body, or invalid input. If the Text Transform rejects its input, this includes the execution report and the nodes already attempted. |
| `401` | Missing or invalid Bearer token. |
| `404` | The workflow could not be found for the authenticated user. |
| `413` | Request body exceeds 16 KiB. |
| `415` | Unsupported request encoding. |
| `422` | The saved graph failed engine validation. The report includes graph issues. |
| `504` | The engine exceeded its five-second execution limit. The report includes completed and interrupted nodes. |
| `500` | An unexpected server or execution error. |

The server sets the execution limit. A disconnected client cancels work through the engine's abort signal. Responses that contain reports use `Cache-Control: no-store`. This endpoint is intended for short local MVP runs. Long-running and background workflows will need a job queue and a separate results API.

## Try it in Postman

Start the backend against the local PostgreSQL database with the existing migrations applied. The default backend URL is `http://localhost:8000`.

1. Send `POST /api/auth/login` with your email and password as JSON. Copy the response's `accessToken`.
2. Set Authorization to **Bearer Token** for the workflow requests and use that token. Send `POST /api/workflows` with `{"name":"Uppercase and wait"}`. Copy the workflow `id` from the response.
3. Send `PATCH /api/workflows/{id}` with the following raw JSON body to save a draft graph.

```json
{
  "nodes": [
    { "id": "start", "type": "manualTrigger", "position": { "x": 0, "y": 0 }, "data": {} },
    { "id": "uppercase", "type": "transform", "position": { "x": 200, "y": 0 }, "data": { "operation": "uppercase" } },
    { "id": "wait", "type": "delay", "position": { "x": 400, "y": 0 }, "data": { "durationMs": 100 } }
  ],
  "edges": [
    { "id": "start-uppercase", "source": "start", "target": "uppercase" },
    { "id": "uppercase-wait", "source": "uppercase", "target": "wait" }
  ]
}
```

4. Send `POST /api/workflows/{id}/run` with `Content-Type: application/json` and `{"input":{"text":"hello nexora"}}`. Expect HTTP 200, `output.text` set to `HELLO NEXORA`, and results ordered `start`, `uppercase`, `wait`.
5. Try `{"input":{"text":42}}` to see an HTTP 400 report with `INVALID_TRANSFORM_INPUT`. To test cancellation by deadline, save the same graph with a delay greater than 5,000 ms, then run again. Expect HTTP 504 and a cancelled delay result.

## Send Email

**Send Email** sends one plain-text transactional message through Resend. The recipient can come from the incoming JSON or a fixed address.

| Setting | Value |
| --- | --- |
| Source path | Set `recipientPath` to one field path, such as `email` or `data.email`. At runtime it must resolve to one email address. Existing nodes use this mode. |
| Fixed email address | Set `recipientMode` to `static` and `recipientEmail` to one email address. The server validates the address when saving the workflow. |
| `subject` | A single-line subject template of up to 200 characters. |
| `text` | A plain-text body template of up to 5,000 characters. Line feeds and tabs are allowed. |

Each template accepts up to 16 placeholders such as `{{name}}`, `{{items[0].label}}`, or `{{saveLead.id}}`. Braces are reserved for placeholders. Values come from the previous node's actual JSON output. Strings, finite numbers, and booleans can be interpolated. Each value is limited to 1,000 characters, and the rendered subject and body must still fit their limits. Missing fields, nulls, containers, control characters in headers, credential paths, and recognizable credentials fail the step before sending. Keep secrets out of free-form template text and runtime fields.

### Backend configuration

| Variable | Purpose |
| --- | --- |
| `EMAIL_SEND_MODE` | `disabled` by default. Set `test` or `live` explicitly. Unknown values fail closed. |
| `RESEND_API_KEY` | Server-only Resend API key. Use a key with sending permission. |
| `EMAIL_FROM` | One sender mailbox that Resend authorizes, without a display name. |
| `EMAIL_TEST_RECIPIENTS` | Comma-separated exact approved addresses for test mode, for both trigger types. |
| `EMAIL_WEBHOOK_RECIPIENTS` | Comma-separated exact approved addresses for live webhook workflows. An empty list blocks live webhook sends. |

Each list supports up to 32 mailboxes. Domains are compared case-insensitively and local parts must match exactly. Test mode only sends to its allowlist. Use Resend's simulation addresses for testing since other approved mailboxes can receive real mail. SDK debug logging must stay off so provider error bodies stay out of logs. [Resend test addresses](https://resend.com/docs/dashboard/emails/send-test-emails)

An owner can attempt five sends per minute, across manual and webhook runs, with a shared limit of 20 per backend process per minute. These fixed-window counters reset on restart and are independent across instances. Provider failures and cancellations after dispatch count toward the quota.

A successful node appends `sendEmail: { "status": "accepted" }`, or the next free numbered key if the input already contains that field. Arrays and scalar inputs are preserved under `input`. Acceptance means Resend acknowledged the request. Final delivery and inbox placement are unconfirmed. Persisted execution history retains redacted payload summaries. The email content, recipient, provider ID, API key, and provider error body are omitted from those summaries.

The provider idempotency key combines the server-generated execution identity, owner, workflow, trigger, and node ID. A verified webhook uses its PostgreSQL claim ID. Attempts with the same identity and message reuse the key within Resend's 24-hour window. Nexora performs no automatic retry. Starting another manual run or sending a new webhook delivery creates a different execution and can send another email. Cancellation or a lost response can leave acceptance unknown, and a later workflow failure cannot undo an accepted send. [Resend idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys)

### Manual smoke test

1. Use a local PostgreSQL database with existing migrations through `0005_add_leads.sql` applied. In the backend process environment or your private `backend/.env`, set the variables below and substitute a sender and API key authorized by Resend. Restart both the backend and frontend after updating the code. The standard dev command is `npm run dev` in each directory.

   ```dotenv
   EMAIL_SEND_MODE=test
   EMAIL_TEST_RECIPIENTS=delivered@resend.dev
   EMAIL_FROM=onboarding@resend.dev
   RESEND_API_KEY=<your private sending key>
   ```

2. In the editor, connect **Manual Trigger → Save Lead → Send Email → Condition**. Use the Save Lead defaults. In the first Send Email, choose **Source path**, set the path to `email`, the subject to `Welcome {{name}}`, and the body to `Lead ID {{saveLead.id}}`.
3. Enter `{"field":"budget","operator":"greaterThan","value":50000}` in the Condition settings. Add a second Send Email and connect it to the Condition’s **True** output. Leave **False** unconnected. Choose **Fixed email address**, enter `delivered@resend.dev`, set the subject to `Sales lead for {{name}}`, and set the body to `Budget {{budget}}`. Select **Save workflow**.
4. Select **Run Workflow** and enter `{"name":"Demo Lead","email":"delivered@resend.dev","budget":75000}`. Expect a true Condition and both email steps marked **Accepted by the email provider**. Repeat with `{"name":"Demo Lead","email":"delivered@resend.dev","budget":30000}`. Expect a false Condition and only the welcome email step in the run. Verify both decisions and the redacted payloads in **Executions**.
5. Clear the fixed address or enter `invalid` and attempt to save. Expect a recipient validation message. Restore `delivered@resend.dev` before running again.

### Signed webhook smoke test

1. Build the same graph with a **Webhook Trigger** in place of the Manual Trigger. Use `data.name`, `data.email`, and `data.budget` in Save Lead. Use `data.email` in the welcome email, `{{data.name}}` and `{{data.budget}}` in the templates, and `data.budget` in the Condition. Keep `{{saveLead.id}}` in the welcome body. [Configure webhook signing](WEBHOOK_TRIGGER.md#registration-and-local-signing), save the graph, register event type `demo.email` with fields `{"email":"string","name":"string","budget":"number"}`, and enable it.
2. Use the local [webhook signing helper](WEBHOOK_TRIGGER.md#registration-and-local-signing) with your registration URL, key ID, and signing secret. Save the JSON below as the event file and send it with a fresh delivery ID. Change `75000` to `30000` and send again with a different fresh delivery ID. Expect HTTP 200 for each and verify the same branch decisions and email steps in **Executions**.

   ```json
   {"type":"demo.email","data":{"email":"delivered@resend.dev","name":"Demo Lead","budget":75000}}
   ```

If you just ran the manual smoke test with the same account, wait for the next minute to start before sending these events so the runs fit within the shared owner limit.

## Automated checks

Run these from `backend`.

- `npm test` builds the backend and runs the database-independent engine, HTTP, email, webhook, mapping, condition, planner, and history tests. The workflow API tests use the real JWT middleware and engine with mocked persistence.
- Run `npm run test:integration` with `DATABASE_URL` pointing to an isolated, migrated test database. The suite creates and removes its own fixtures, exercises both delivery paths, and mocks the Resend transport.
- Run `npm run test:editor` from `frontend` to check Send Email settings validation, save/reload, and undo/redo.

## Execution history storage

Migration `0002_add_execution_history.sql` defines the storage for completed execution reports. Migration `0004_add_condition_result.sql` adds the nullable decision field. The run endpoint persists the execution row and its ordered steps together in one transaction.

| Execution field | Purpose |
| --- | --- |
| `id` | Database-generated UUID for the run. |
| `userId` | Required owner UUID. User deletion cascades to that user's runs and steps. |
| `workflowId` | Link to the saved workflow. Workflow deletion sets it to null and preserves history. |
| `workflowNameSnapshot` | Name captured at execution time, retained across renames and deletion. |
| `status` | `success`, `failed`, or `cancelled`, from the engine report. |
| `input`, `output` | Redacted JSONB markers for the run input and available final output. Failed and cancelled runs have SQL null output. |
| `errorCode`, `errorMessage` | Engine error code and fixed, safe message for unsuccessful runs. Both are null on success. |
| `startedAt`, `finishedAt` | Engine start and finish times as timestamps with time zone. |
| `durationMs` | Engine-measured elapsed milliseconds, including fractional precision. |
| `createdAt` | Database insertion time used for retention. |

| Step field | Purpose |
| --- | --- |
| `id`, `executionId` | Database-generated step UUID and required parent run UUID. Deleting the run deletes its steps. |
| `nodeId`, `nodeType` | Identify the node that ran and the executor used. |
| `conditionResult` | The boolean outcome for a successful Condition step. Null for other steps and earlier records. |
| `stepOrder` | Zero-based position in the engine report. Unique within a run. |
| `status`, `input`, `output` | Node outcome and redacted JSONB markers. Output is SQL null when the step failed or was cancelled. |
| `errorCode`, `errorMessage` | Safe error details for unsuccessful steps. |
| `startedAt`, `finishedAt`, `durationMs` | Timing measured for that node. |

### Privacy and payload limits

Phase 3 accepts ordinary JSON, including free-form text and nested metadata. A token or password can appear under any key or as a top-level value. The history mapper stores only markers such as `{"type":"object","redacted":true}`. The marker has a fixed shape with six allowed types, at most 34 bytes in compact JSON. The database checks enforce that shape. A successful JSON null value has its own marker. The mapper also caps a report at 100 steps and looks up stored error messages by error code. Exception text, graph issue details, and raw payloads stay out of the history record.

Use workflow names and node IDs as non-secret labels. The name snapshot and node identifiers preserve those labels as supplied by the saved workflow. The storage mapper takes the authenticated owner's UUID and never needs authorization headers, JWTs, refresh tokens, or integration credentials. Future node integrations should keep credentials in dedicated secret storage and preserve the marker policy for arbitrary payloads. Any richer history fields should come from a reviewed allowlist of bounded, non-secret metadata.

### Ownership and retention

History and analytics queries scope by the authenticated user's UUID. Step reads are authorized through the parent execution. Execution indexes cover newest-first lists, workflow and status filters, and owner-scoped time ranges for chart counts and duration summaries. The unique step index supports ordered retrieval.

## History and analytics endpoints

Use Bearer authentication for each request. All three endpoints return `Cache-Control: no-store`.

| Request | Response |
| --- | --- |
| `GET /api/executions?page=1&limit=20` | Newest-first execution summaries and pagination totals. Optional `workflowId` and `status` filters. Page and limit are capped at 10,000 and 100. |
| `GET /api/executions/:id` | A single execution with safe errors, redacted payload markers, and steps in ascending `stepOrder`. Retained records for deleted workflows have `workflowId: null`. Missing and other-user IDs return HTTP 404. |
| `GET /api/executions/analytics?period=7d` | The authenticated owner's counts, success rate, average duration, and chronological time buckets for the requested period. |

Analytics accepts `24h`, `7d`, `30d`, or `90d` and defaults to `7d`. Invalid query parameters return HTTP 400. The response contains `period`, `resolution`, `timezone`, `from`, `to`, `metrics`, and `buckets`. Counts use execution start times in the rolling half-open interval `[from, to)`.

- `metrics` contains `total`, `successful`, `failed`, `cancelled`, `successRate`, and `averageDurationMs`. The rate is successful runs divided by all runs in the range. Average duration is the mean across all outcomes. Both values are `null` for an empty range.
- `buckets` contains the four counts and the UTC start timestamp for each intersecting calendar interval. The `24h` range uses UTC hours. The other ranges use UTC days of 24 hours each. The first and last buckets can be partial, and empty buckets have zero counts. Bucket totals add up to the overall totals.
- PostgreSQL calculates the aggregates independently of history pagination. The dashboard uses those aggregates for the selected period and sums returned bucket counts when the chart is zoomed.
