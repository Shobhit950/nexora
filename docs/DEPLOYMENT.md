# Nexora MVP deployment

Deploy the Vite frontend to a static host such as Vercel. Run the compiled Express API and scheduler on an always-on Node.js service such as Railway. Use managed PostgreSQL such as Neon. Groq, OpenRouter, Slack, and Resend keep their existing integrations. The frontend API proxy, container, and database conventions also work with equivalent providers.

## Build and start the backend

Use Node.js 24. Run the following from `backend/` in the build stage. The TypeScript compiler emits the entry point at `dist/server.js`.

```sh
npm ci --include=dev
npm run build
```

In a Node.js runtime package, include `dist/`, the package files, and production dependencies. Set `NODE_ENV=production` in the runtime environment and use these commands.

```sh
npm ci --omit=dev
npm start
```

`npm start` runs `node dist/server.js`. `npm run dev` still uses the TypeScript watcher. The backend uses the platform-provided `PORT` or defaults to `8000`. The container runs as the unprivileged `node` user.

For Railway, set the service root to `backend/` and use its Dockerfile with the final `runtime` stage. Leave the start command at the image default. Set the deployment health check to `/api/db-health`. Give the process at least 25 seconds between SIGTERM and forced termination, for example with `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=25`. [Railway health checks](https://docs.railway.com/deployments/healthchecks) · [Railway teardown](https://docs.railway.com/deployments/deployment-teardown)

## Environment

Set production values through the hosting services' environment configuration or a secret manager. The repository examples use placeholders. Give all replicas the same JWT and encryption keys. Preserve the encryption keys across deployment and restore operations so existing webhook and Slack registrations remain decryptable.

| Backend variable | Production use |
| --- | --- |
| `NODE_ENV`, `PORT` | Set `production`. The host normally supplies the port. |
| `DATABASE_URL` | Runtime PostgreSQL connection URL with certificate and hostname verification, for example `sslmode=verify-full` with a trusted provider CA. |
| `DATABASE_MIGRATION_URL` | Optional direct URL for the migration job. It takes precedence over `DATABASE_URL` for Drizzle migrations. |
| `DATABASE_POOL_MAX` | Maximum connections per backend instance. Default 10, allowed 1 to 100. Start with a value within the database quota after accounting for every replica and deployment overlap. |
| `AUTH_PROXY_SECRET` | Shared server-only secret for the Vercel login/signup functions and the API. Generate at least 32 random bytes. Set the same value on both hosts before switching production traffic. |
| `JWT_ACCESS_SECRET` | Server-only random secret of at least 32 bytes. Access tokens expire after 15 minutes. |
| `REFRESH_TOKEN_DAYS` | Absolute refresh session lifetime. Default 7 days, allowed 1 to 365. Rotation keeps the original expiration. |
| `FRONTEND_ORIGIN` | Required exact frontend HTTPS origin, such as `https://app.example.com`. No path or wildcard. |
| `PUBLIC_WEBHOOK_ORIGIN` | Public HTTPS backend origin for the webhook URLs displayed in the editor, such as `https://api.example.com`. Set this when the browser API is proxied through a different host. |
| `WEBHOOK_ENCRYPTION_KEY`, `SLACK_WEBHOOK_ENCRYPTION_KEY` | Separate, stable, canonical base64 encodings of 32 random bytes for encrypted webhook signing keys and Slack connections. Supply the key for each enabled integration. |
| `AI_PROVIDER`, `GROQ_API_KEY`, `GROQ_MODEL` | Set `AI_PROVIDER=groq` and supply the server-only key. `GROQ_MODEL` can override the built-in model. Use a model that supports the requested JSON output. |
| `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | Server-only settings if using OpenRouter. The provider defaults to OpenRouter when `AI_PROVIDER` is unset or blank. |
| `EMAIL_SEND_MODE`, `RESEND_API_KEY`, `EMAIL_FROM` | Start with email disabled. For testing or launch, explicitly choose `test` or `live`, supply a sending-only key and a verified sender. Keep `RESEND_DEBUG` unset or false. |
| `EMAIL_TEST_RECIPIENTS`, `EMAIL_WEBHOOK_RECIPIENTS`, `EMAIL_SCHEDULE_RECIPIENTS` | Comma-separated exact addresses. Test mode requires its list, and live webhook and schedule executions each require their corresponding list. Empty lists block those deliveries. |
| `SCHEDULER_ENABLED`, `SCHEDULER_POLL_MS` | Worker defaults to enabled with a 15-second interval. Set `false` for an API-only replica if a separate always-on replica handles schedule polling. Allowed interval is 1,000 to 60,000 ms. |
| `ENABLE_HTTP_REQUEST` | Defaults to disabled in production. Enable only with a reviewed outbound network policy. |

| Frontend build variable | Production use |
| --- | --- |
| `AUTH_PROXY_SECRET` | Server-only Vercel function variable shared with the Railway API. Keep it outside the browser environment. |
| `BACKEND_ORIGIN` | Required by `frontend/vercel.mjs`. Exact public HTTPS API origin for build-time rewrites. It is a public address. |
| `VITE_API_BASE_URL` | Leave unset or set to `/` for the Vercel proxy. For direct API access on another static host, use a same-site HTTPS API origin. All `VITE_*` settings are public. |

The root `.env.example` documents `POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB` for local Compose only. The dev Compose port binds to loopback. The managed database needs no application host port mapping. The local signing and tunnel helpers use `NEXORA_WEBHOOK_SECRET`, `NEXORA_TALLY_REGISTRATION_ID`, and the verification example's `NEXORA_TALLY_SIGNING_SECRET` and `NEXORA_TALLY_FORM_ID`. Those variables are unnecessary in the deployed frontend and API.

## Frontend, auth, and CORS

Set the Vercel project root to `frontend/`, select the Vite framework and Node.js 24, and set `BACKEND_ORIGIN` to the deployed backend origin. Use `npm ci`, `npm run build`, and the `dist/` output. The configuration proxies browser API route groups to the backend. Login and signup use Vercel Node functions to sign the client IP. The other browser API routes use direct rewrites. It also serves `index.html` for SPA navigation, including refreshed dashboard routes. API and asset requests stay outside the SPA fallback. Webhook providers call the backend directly. [Vercel project configuration](https://vercel.com/docs/project-configuration/vercel-ts) · [Vercel external rewrites](https://vercel.com/docs/routing/rewrites)

Use the frontend origin for browser requests and set that exact value on the backend. The browser's API requests include credentials. Login and refresh use a host-only, HttpOnly, Secure, SameSite=Lax refresh cookie scoped to `/api/auth`. The browser stores short-lived access tokens in memory. Refresh atomically rotates the server-side hash, and logout revokes the refresh session and clears the cookie. Auth responses use `Cache-Control: no-store`. Keep the request's browser `Origin` and both `Set-Cookie` headers intact through the proxy. POSTs with an explicitly foreign origin are rejected. Non-browser requests may omit the Origin header.

The same-origin proxy is preferred when the hosting providers use unrelated site domains. Direct calls between unrelated sites can lose the refresh cookie due to SameSite or browser third-party cookie policy. A direct layout can use same-site HTTPS hosts such as `app.example.com` and `api.example.com` with exact CORS and credential settings. Use separate staging services for previews and set their own frontend origin. Express leaves trust proxy disabled. Cookie security comes from production configuration, and webhook throttling uses the TCP peer address.

## Authentication rate limits

Each POST to login or signup counts before JSON parsing, account lookup, or password hashing. Each endpoint has a separate, fixed 60-second window per API process. A denied request returns HTTP 429 and Retry-After in seconds.

| Request path | Login per window | Signup per window |
| --- | ---: | ---: |
| Vercel, per IPv4 address or IPv6 /64 | 10 | 5 |
| Vercel, total per replica | 240 | 60 |
| Direct Railway, shared per replica | 30 | 15 |

The Vercel Node functions sign the platform-managed x-vercel-forwarded-for address with a 30-second HMAC proof bound to the method and action. Missing or invalid proof uses the direct allowance. Express trust proxy remains disabled. The API ignores unauthenticated forwarded addresses. Direct callers can exhaust the shared direct allowance without consuming the separate Vercel allowance. Counters reset on restart, and multiple replicas each have their own counters. Fixed windows permit adjacent bursts at the boundary. Distributed attempts may still reach one account from multiple addresses. The limiter stores no email addresses and imposes no account-wide hard lockout.

### Rollout and controlled production checks

1. Set the same new server-only AUTH_PROXY_SECRET on Railway and Vercel using at least 32 random bytes. Preserve BACKEND_ORIGIN and FRONTEND_ORIGIN. Deploy Railway first, then Vercel. No migration is required. During the transition, the old frontend uses the shared direct allowance.
2. Start with a fresh window in staging or a quiet production test window. Send empty JSON POSTs with the real frontend Origin. Stop at the first 429. On Vercel expect request 11 for login and 6 for signup to return 429 with Retry-After. On direct Railway expect request 31 for login and 16 for signup. Test the shared bucket in staging when possible. After expiry verify recovery with one request.
3. Confirm a second Vercel client still has its own allowance. Repeat a rejected request with forged X-Forwarded-For, X-Real-IP, x-vercel-forwarded-for, and x-nexora-auth-* headers. Confirm they do not produce a new bucket. This checks the platform IP header and the proxy proof across real hosting boundaries. Confirm rejected direct traffic does not consume Vercel capacity.
4. Verify login and refresh cookies, logout, and protected navigation with a synthetic account. Check that the signup and login routes are Vercel functions and that other APIs retain their rewrites. Check both Railway health endpoints and webhook handling.

## PostgreSQL migration

1. Take a backup or verify the managed provider's restore point. Confirm the target database in the release job and keep the application and database in nearby regions.
2. In a single migration job with the deployment migration credentials, run `npm ci --include=dev` and `npm run db:migrate` from `backend/`. Keep the direct migration URL out of the runtime service if it carries DDL privileges.
3. Deploy the runtime after the job succeeds. All nine migrations from `0000` through `0008` must stay in their existing journal order. Run migrations once per rollout, outside replica startup.

For containers, these commands run from the repository root. Inject the referenced environment variable into the job through the secret manager before running it.

```sh
docker build --target migrate -t nexora-migrate ./backend
docker run --rm --env DATABASE_MIGRATION_URL nexora-migrate
docker build --target runtime -t nexora-backend ./backend
```

Use provider-verified TLS for both endpoints. A managed transaction-pooling endpoint can serve runtime traffic. Use a direct endpoint for migrations and back up the encryption keys alongside the deployment credentials. Scheduler claims use transactions and row locks, so the runtime connection path must keep each transaction on one PostgreSQL connection. Budget the application pools and leave capacity for other connections. [Neon connection options](https://neon.com/docs/connect/connect-from-any-app)

## Scheduler

Keep at least one worker process running continuously. Disable sleeping and scale-to-zero for that service. Scheduling depends on local polling, so an incoming request cannot reliably wake the backend in time for an occurrence.

Each enabled worker polls in bounded batches of 12 and runs at most three claims at once. PostgreSQL row locks with `SKIP LOCKED` and occurrence uniqueness coordinate across instances. Expired claims are marked abandoned and are not automatically replayed. An occurrence less than 60 seconds late can run on a later poll. Older missed occurrences are skipped and the next future time is calculated. The scheduler stops admitting new work on shutdown and drains the current cycle within the process shutdown budget. Provider calls have their own deadlines. [Schedule Trigger behavior](SCHEDULE_TRIGGER.md) · [Railway serverless mode](https://docs.railway.com/deployments/serverless)

## Public webhooks and notification providers

- Set `PUBLIC_WEBHOOK_ORIGIN` to the stable backend HTTPS host. Use the existing Webhook Trigger URL in the editor, `https://api.example.com/api/webhooks/<registration-id>`. Keep ngrok and the restricted proxy as local tools. Publish to the production form only when the receiving registration and matching signing secret are ready. [Tally setup](TALLY_WEBHOOK_INTEGRATION.md) · [Nexora signing contract](WEBHOOK_TRIGGER.md)
- Forward the exact POST path, signature headers, and uncompressed body to the backend. Keep capture of payloads and signatures disabled. The receiver bounds the body to 64 KiB, applies the registration's body policy, verifies provider-specific signing and the configured Tally form, and claims delivery IDs in PostgreSQL. Nexora's dedupe window is 24 hours and Tally's is 48 hours. Unsigned requests get `401`. Check `/api/webhooks` ingress rate limits as part of rollout. Deduplication is shared across replicas, and request and concurrency throttles are per process.
- Configure Slack through the workflow owner's Integrations page. Keep incoming webhook URLs in the encrypted connection store. Configure AI only in the backend, and apply a provider spending limit appropriate to the deployment. AI is authenticated and rate-limited per process and returns drafts. Enable Resend live sending only after verifying a sending domain and configuring the required recipient lists.

## Health, security, and limitations

- `/api/health` checks HTTP liveness. `/api/db-health` checks database connectivity and returns `503` on failure. Both are uncached and omit diagnostics and secrets. A healthy database probe does not replace the migration job.
- Verify authentication rate limits on both public origins before launch. Use platform monitoring for repeated authentication failures, AI and webhook rate-limit responses, and worker failures.
- Keep HTTP Request disabled on the public MVP unless outbound restrictions are configured. The executor checks destinations, resolves and pins public addresses, and rejects redirects, with tests for SSRF defenses. Webhook graphs continue to disallow HTTP Request. Execution history keeps redacted payload summaries. The leads table intentionally stores submitted contact details, so restrict database access and define a retention policy.
- Webhook processing is synchronous. The execution engine has a five-second deadline. Identified Tally requests have a nine-second response target, while Tally itself expects a response within ten seconds. Slow upload, database work, and proxy latency can exceed that window. A duplicate can acknowledge a durable claim while the original is pending, failed, or cancelled. Save Lead and provider calls may have completed before a later error. Check execution history before deliberately replaying a delivery.
- Analytics is already lazy-loaded and imports individual ECharts modules. Its chart bundle is over the Vite size warning threshold. Splitting it further would still load the chart dependencies for analytics, so the configuration preserves the existing loading behavior.

## Rollback

Retain the previous backend image, frontend deployment, database recovery point, and matching environment configuration. If an app rollout fails, revert the backend and frontend to compatible builds while retaining applied migrations. Avoid manually deleting migration ledger entries, reversing schema changes, or changing encryption keys. Check that the rollback version supports enabled registrations. A build predating native Tally cannot receive Tally events. For a database incident, restore to an isolated target and check the ledger, registrations and encryption keys before switching traffic.

## Post-deployment smoke test

1. Confirm both backend health endpoints and that production uses the intended database and migration journal.
2. Open a protected dashboard URL directly. Verify sign-in, reload persistence, sign-out, and blocked access after sign-out. Check Settings theme and time-zone persistence.
3. Run a test Manual workflow and verify redacted history. Enable a safe test Schedule workflow and confirm a single occurrence and the next scheduled time.
4. Submit a signed test event from Tally to the configured test workflow and verify the lead and branch in history. Send an unsigned probe and confirm rejection without a run. Keep test recipients and Slack channels controlled.
5. Generate a draft with Groq. Verify Slack and Resend against approved test destinations before enabling live notification workflows.
