# Persistent Schedule Trigger

Add a **Schedule Trigger** in the workflow editor, connect the actions, and save the graph. Select the trigger and click **Enable schedule** to start it. The inspector shows the backend’s activation state and next and last execution timestamps. The history list and detail page identify the trigger as **Manual**, **Webhook**, or **Scheduled**.

## Configuration

Set the trigger node’s `data` to one of these configurations.

| Mode | Example | Rules |
| --- | --- | --- |
| Interval | `{"mode":"interval","every":15,"unit":"minutes"}` | Whole numbers from 1 to 1,440 minutes or 1 to 168 hours. An hour is 60 elapsed minutes. |
| Daily | `{"mode":"daily","time":"09:30","timezone":"Asia/Kolkata"}` | A 24-hour local time in `HH:mm` and an IANA timezone. |
| Weekly | `{"mode":"weekly","weekday":"monday","time":"09:30","timezone":"America/New_York"}` | A lowercase weekday from `monday` through `sunday`, local time, and an IANA timezone. |

Interval schedules start one full interval after activation or a cadence edit. The stored cadence continues across ordinary polling delays and missed runs. Calendar schedules use the runtime’s IANA timezone data. Enter a named region such as `Asia/Kolkata`, or use `UTC` or `GMT`. When a clock moves forward and the selected local time does not exist, the scheduler skips that day or week. When a local time occurs twice, the earlier instant is the only occurrence. Timestamp storage and API timestamps use UTC. The inspector formats them in the configured timezone.

The saved graph provides the only copy of the schedule configuration and timezone. Zod checks the configuration and the existing graph validator enforces a single trigger and the normal topology rules. Scheduled graphs can use conditional branching and existing actions. HTTP Request observes the server’s existing enable flag and destination protections. Scheduled email uses the existing delivery mode and rate limits, with a scheduled recipient allowlist in live mode.

## API and lifecycle

| Request | Behavior |
| --- | --- |
| `GET /api/workflows/:id/schedule` | Reads the authenticated owner’s schedule status. |
| `PUT /api/workflows/:id/schedule` with `{"enabled":true,"workflowVersion":"2026-12-11T09:00:00.000Z"}` | Validates the saved graph and enables its schedule. Send the exact `updatedAt` from the last workflow read or save as `workflowVersion`. A stale version returns 409. |
| `PUT /api/workflows/:id/schedule` with `{"enabled":false}` | Disables future admissions and returns the updated status. |

The response includes `scheduleId`, `state` (`unconfigured`, `disabled`, `enabled`, or `invalid`), effective `enabled`, persisted `activationEnabled`, `reason`, `timezone`, `nextRunAt`, `lastRunAt`, and `workflowStatus`. `lastRunAt` is the most recent admission time, including a run that subsequently fails or loses its worker. History provides the outcome whenever the engine report was saved. A due time can remain visible while the poller processes it. An invalid saved graph is ineligible, and a worker clears its activation when it encounters the invalid run.

An owner can retain up to 50 schedules, with one row per workflow. The first activation creates the row. Disabling retains it and its last-run timestamp. Removing the trigger frees the slot. Disabling or editing abandons pending claims under the same workflow lock used for admission. Editing the existing trigger’s settings recalculates the next time. Replacing the trigger requires activation again. Changes to the graph that preserve the cadence keep the next time and invalidate claims for the previous graph. Once a worker admits a run, the engine uses that graph snapshot even if the workflow is subsequently edited, disabled, or deleted.

Saving a new graph leaves scheduling disabled until explicit activation. AI generation returns a validated draft and a review item. The editor saves an applied AI schedule with `disableSchedule: true` on the existing workflow PATCH endpoint so an existing activation cannot carry over. Manual and signed webhook entry points require their own trigger types.

## PostgreSQL scheduler

Apply `backend/drizzle/0007_add_workflow_schedules.sql` through the Drizzle migration journal in a migrated environment. It adds `workflow_schedules` and `schedule_occurrences` and records a source on existing execution history. The migration identifies historical webhook runs using trigger steps and retained delivery links. Remaining legacy runs receive the manual default. The schedule’s composite foreign key binds it to the workflow and its owner. Workflow deletion cascades to the schedule and its occurrences. Execution history remains available when a workflow is deleted.

Each backend worker polls enabled, due schedules using PostgreSQL time. The due query uses a partial index and locks workflow rows with `FOR NO KEY UPDATE SKIP LOCKED`. A transaction inserts the durable occurrence and advances the schedule. A unique key on schedule, revision, and scheduled time prevents repeat claims. A partial unique index permits one claimed or running occurrence per schedule. Admission rechecks the saved graph, workflow status, schedule revision, and lease under the workflow lock before taking the graph snapshot. Finishing the occurrence and persisting execution history share one transaction. One process handles up to 12 candidates per poll, with up to three concurrent runs and one poll in flight. Each run uses the existing five-second execution limit.

### Missed runs and recovery

- An established worker admits a due occurrence only while its due time is less than 60 seconds old. For historical occurrences it advances directly to the next future time, preserving interval cadence. Downtime does not create a replay backlog.
- A newly started worker lets established workers claim recent occurrences that predate its first poll. If none do, those occurrences age out and are advanced on a later poll. A restart can therefore leave a missed due timestamp visible briefly.
- Claims and admitted runs have 60-second leases. A worker marks expired claims abandoned and never dispatches the same occurrence again. A process that stops after claiming but before admission skips that occurrence. If it stops during an action, the provider may have accepted the request. If it stops after a provider accepts a request but before history commits, the action may have happened without a history entry. The scheduler does not retry those occurrences. Later occurrences proceed as usual.
- PostgreSQL coordinates occurrence admission across workers. Delivery to external providers has no exactly-once guarantee. The existing Resend idempotency key also includes the occurrence and node. Slack remains subject to the provider’s delivery behavior.
- On shutdown, the server stops polling and waits for admitted work and HTTP requests before closing PostgreSQL connections. After the 20-second shutdown deadline, an unfinished claim is handled by lease recovery. Terminal occurrence records remain until their schedule is deleted.

### Run input

The trigger passes this JSON directly to downstream nodes. Paths such as `scheduledAt` and `timezone` are available to Mapping and Condition. Map fields into an action’s expected input shape where needed. History continues to store redacted payload summaries.

```json
{
  "triggerType": "schedule",
  "scheduleId": "52d06877-bf83-4d39-a692-ad9fb90246b8",
  "occurrenceId": "bcd34aa6-f6c9-48d7-b995-93a7f6f2546e",
  "scheduledAt": "2026-12-14T03:30:00.000Z",
  "startedAt": "2026-12-14T03:30:02.000Z",
  "timezone": "Asia/Kolkata"
}
```

### Backend environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `SCHEDULER_ENABLED` | `true` | Enables polling in this backend process. Set `false` for an API-only instance. |
| `SCHEDULER_POLL_MS` | `15000` | Polling interval in milliseconds from 1,000 to 60,000. Use the default for headroom within the late window. |
| `EMAIL_SCHEDULE_RECIPIENTS` | Empty | Comma-separated exact recipient addresses permitted for live scheduled sends. Test-mode scheduled sends use `EMAIL_TEST_RECIPIENTS`. |

Use consistent HTTP and delivery configuration across workers. This feature uses Node’s built-in `Intl` timezone support and adds no dependencies.

## Local startup and home integration testing

Use a dedicated local PostgreSQL database for the integration tests. Set `DATABASE_URL` in `backend/.env` to that database and configure a local `JWT_ACCESS_SECRET`. If using the repository’s Docker Compose PostgreSQL, set its `POSTGRES_*` variables in the repository’s root `.env`, then run `docker compose up -d postgres` from the repository root. The Compose service exposes PostgreSQL on host port 5433. Run the integration suite before starting any schedule worker against the test database. The suite creates and cleans up its own users and workflow fixtures.

From the repository root in PowerShell, once the home database is reachable:

```powershell
Set-Location backend
npm.cmd ci
npm.cmd run db:migrate
npm.cmd run test:integration:schedule
npm.cmd run test:integration
```

For a local smoke test after migration, run these commands in separate terminals opened at the repository root.

```powershell
Set-Location backend
npm.cmd run dev
```

```powershell
Set-Location frontend
npm.cmd ci
npm.cmd run dev
```

Create a workflow with a one-minute Schedule Trigger, save and enable it in the inspector, and open execution history after the due time. Disable the schedule and verify that the next execution clears. The offline suites use `npm.cmd test` in each package and require no PostgreSQL connection.

## Implementation files

| Directory | Added | Updated |
| --- | --- | --- |
| Repository root and docs | `docs/SCHEDULE_TRIGGER.md` | `README.md` |
| `backend` | | `.env.example`, `package.json` |
| `backend/drizzle` | `0007_add_workflow_schedules.sql`, `meta/0007_snapshot.json` | `meta/_journal.json` |
| `backend/src` | | `server.ts` |
| `backend/src/scheduling` | `next-occurrence.ts`, `schedule-config.ts`, `schedule-policy.ts`, `schedule-run.service.ts`, `schedule.repository.ts`, `schedule.service.ts`, `scheduler.ts` | |
| `backend/src/__tests__` | `schedule.test.ts`, `schedule.integration.ts` | `ai-workflow.test.ts`, `execution-history.test.ts`, `workflow-run.test.ts` |
| `backend/src/engine` | | `execution-engine.ts`, `execution.types.ts`, `graph-validator.ts`, `examples/uppercase-delay.demo.ts`, `__tests__/send-email.test.ts` |
| `backend/src/services` | | `email.service.ts`, `workflow-generation.service.ts`, `workflow-run.service.ts`, `workflow.service.ts` |
| `backend/src/validators` | | `ai-workflow.schema.ts`, `workflow-graph.schema.ts`, `workflow.validator.ts` |
| Other backend directories under `src` | | `branching/branching-validator.ts`, `config/env.ts`, `controllers/workflow.controller.ts`, `db/execution-history.mapper.ts`, `db/schema.ts`, `routes/workflow.routes.ts`, `webhooks/webhook-receiver.ts` |
| `frontend/src/components/workflow-editor` | `ScheduleSettings.tsx`, `scheduleDraft.ts`, `useWorkflowSchedule.ts` | `WorkflowCanvas.tsx`, `WorkflowNodes.tsx`, `WorkflowPanels.tsx`, `generatedWorkflow.ts`, `graph.ts` |
| `frontend/src/pages` | | `ExecutionDetailsPage.tsx`, `ExecutionsPage.tsx`, `WorkflowEditorPage.tsx`, `executionHistory.css`, `workflowEditor.css` |
| `frontend/src/services` | `scheduleApi.ts` | `executionHistoryApi.ts`, `workflowApi.ts` |
| `frontend/tests` | | `ai-workflow-editor.test.mjs`, `workflow-editor.test.mjs` |
