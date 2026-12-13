# Nexora MVP v1

Nexora is a visual workflow automation app. Build a workflow on a React Flow canvas, choose a trigger, connect actions, and inspect the outcome in execution history.

[Try the interactive demo](https://nexora-peach-eta.vercel.app/demo) | [Open the live Nexora frontend](https://nexora-peach-eta.vercel.app) · [Backend health](https://nexora-production-646c346f.up.railway.app/api/health)

## Interactive portfolio demo

Open the demo to go straight to My Workflows without an account. Explore five sample workflows, build or edit a workflow in the visual editor, and simulate a run. Results appear in Execution History, where you can inspect each step, and update the Analytics charts. Integrations shows sample connection states, and Settings lets you try themes and timezones.

Workflow changes and run history stay in your browser session. AI templates are prebuilt, and schedules, webhooks, and notifications are simulated. Use **Reset Demo** to restore the samples and preferences, or **Open Full Application** to visit the live app.

## What the MVP includes

- Account signup, login, rotating sessions, and owner-scoped workflows and history.
- Manual, recurring Schedule, and signed Webhook triggers.
- Mapping, Transform, Condition, Delay, and Save Lead nodes. Leads are stored in PostgreSQL. Execution history stores redacted payload summaries.
- Groq workflow generation with draft preview and explicit application in the editor.
- Execution history, analytics, and Light, Dark, and System themes with a timezone preference.
- Slack notifications, native Tally form support, and a Resend email action. Email sending is disabled in production. The dedicated production Tally-to-Slack verification is pending.

Production checks covered authentication and tenant isolation, manual workflows and both condition branches, Groq draft generation and execution, automatic scheduling, signed Nexora webhooks and deduplication, and Settings persistence.

## Architecture and stack

| Layer | Technology and responsibility |
| --- | --- |
| Frontend | React, TypeScript, Vite, and React Flow on Vercel. The browser calls a same-origin API proxy. |
| Backend | Express and TypeScript on Railway. The API authenticates users, executes workflow graphs, receives signed webhooks, and runs a polling scheduler. |
| Database | PostgreSQL on Neon with Drizzle ORM. Runtime connections use the pooled endpoint. Migration jobs use the direct endpoint. |
| Integrations | Groq for AI drafts, Tally for form submissions, Slack for notifications, and Resend for transactional email. |

## Local setup

Install Node.js 24 and Docker. From the repository root, create a local `.env` from `.env.example` and choose a local PostgreSQL password. Create `backend/.env` from `backend/.env.example`. Set `DATABASE_URL` to the local Docker database on port `5433` and generate a separate random `JWT_ACCESS_SECRET` of at least 32 bytes. Keep secrets in ignored local files or the hosting provider's secret settings.

Start PostgreSQL and apply migrations to the **local** database.

```sh
docker compose up -d postgres
cd backend
npm ci
npm run db:migrate
npm run dev
```

In a second terminal, start Vite.

```sh
cd frontend
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173). Vite proxies API calls to the backend on port 8000. Set provider credentials only for the integrations you intend to use. Follow the [deployment guide](docs/DEPLOYMENT.md) for production variables and the [Tally guide](docs/TALLY_WEBHOOK_INTEGRATION.md) for webhook setup.

## Known limitations

- The deployment is for portfolio evaluation. The authentication limiter has passed local tests, and rate-limit enforcement still needs to be verified on both public origins after rollout.
- Scheduled workflows need an active backend worker. Sleeping services or exhausted hosting allowances can delay or skip occurrences. [Scheduler behavior](docs/SCHEDULE_TRIGGER.md)
- Webhook execution has a five-second workflow deadline. External delivery and provider quotas affect notification availability.
