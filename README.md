# FactoryMind

FactoryMind is a TypeScript/Next.js application for factory scenario planning, AI-assisted analysis, and persistent operational record keeping. It combines an offline capacity planner, opt-in reports, an asset registry, numeric telemetry ingestion, maintenance work orders, and account-protected AI workflows.

**Factory visuals, dashboard KPIs, the optimization baseline, and deployment are simulations.** FactoryMind does not connect to production machinery, execute OTA updates, certify ergonomic safety, or produce validated remaining-useful-life predictions. Its backend stores real account records; industrial conclusions still require human review.

## Contents

- [Capabilities and boundaries](#capabilities-and-boundaries)
- [Architecture](#architecture)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Create the first account](#create-the-first-account)
- [Configuration reference](#configuration-reference)
- [Using the application](#using-the-application)
- [Backend and API](#backend-and-api)
- [Authentication and authorization](#authentication-and-authorization)
- [Database and migrations](#database-and-migrations)
- [Backups, restoration, and retention](#backups-restoration-and-retention)
- [AI execution and budgets](#ai-execution-and-budgets)
- [Validation and concurrency](#validation-and-concurrency)
- [Privacy and data locations](#privacy-and-data-locations)
- [Production deployment](#production-deployment)
- [Docker Compose](#docker-compose)
- [Health checks and observability](#health-checks-and-observability)
- [Testing and CI](#testing-and-ci)
- [Commands](#commands)
- [Project layout](#project-layout)
- [Troubleshooting](#troubleshooting)
- [Security and operational limits](#security-and-operational-limits)
- [Contributing and roadmap](#contributing-and-roadmap)

## Capabilities and boundaries

| Capability       | What works                                                                           | Boundary                                                               |
| ---------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Dashboard        | Factory animation, sample KPI cards and production chart                             | Illustrative, not live measurements                                    |
| Capacity planner | Baseline/scenario comparison of good output, OEE, energy and energy cost             | Assumptions, not a measured forecast or bottleneck model               |
| Browser reports  | Named summaries, filters, review/reopen, confirmed deletion, CSV export              | Newest 200 records per browser profile/origin                          |
| Server reports   | Private persistence, pagination, versioned edits, imports, CSV                       | Account-owned; no organization/team sharing                            |
| Assets           | Create, list, read, edit and retire equipment records                                | Does not connect to machinery                                          |
| Telemetry        | Authenticated HTTP ingestion of timestamped numeric batches                          | No MQTT, OPC UA, socket stream or automatic collector                  |
| Work orders      | Asset-linked or general maintenance records with lifecycle controls                  | No physical execution, notifications or spare-parts system             |
| Fault analysis   | Validated readings sent to a Genkit/Gemini flow                                      | AI recommendation, not an engineering guarantee                        |
| Optimization     | Goals/constraints analyzed by Gemini                                                 | UI factory context is simulated; REST callers supply their own context |
| Video ergonomics | Bounded video uploads analyzed by an AI flow                                         | Declared MIME checked; no malware scan or certification                |
| Live ergonomics  | Explicit camera use, resized snapshots, sequential calls and session cap             | Submitted provider requests cannot be cancelled                        |
| Accounts         | Invited registration, hashed passwords, expiring/revocable sessions, password change | No verification email, recovery email, SSO or MFA                      |
| Operations       | Migrations, readiness, backup/integrity/prune CLI, audit records                     | Single-host persistent SQLite, not horizontal scaling                  |

## Architecture

```mermaid
flowchart TD
  Browser[React dashboard] --> Local[Browser-local report storage]
  Browser --> Planner[Offline capacity calculations]
  Browser --> API[Next.js REST API /api/v1]
  Browser --> Actions[Authenticated server actions]
  API --> Auth[Sessions and account ownership]
  Actions --> Auth
  Auth --> Quota[Persistent request budgets]
  Auth --> Services[Reports / assets / telemetry / work orders]
  Services --> DB[(SQLite)]
  Quota --> Flows[Genkit flows]
  Flows --> Gemini[Google Gemini API]
```

The backend runs in the same Next.js Node application. Thin route handlers adapt HTTP to independently testable services. SQL uses prepared parameters. Write services use short synchronous SQLite transactions; password derivation and provider calls occur outside write transactions. No database lock is held while waiting on an AI provider.

Browser and server reports are separate destinations. Existing local history is never silently uploaded or removed. The server workspace provides an explicit import action.

## Requirements

- **Node.js 22.13.0 or newer** and npm. CI and Docker use the Node 22 release line.
- A writable **persistent local filesystem**. SQLite is built into Node; no external database installation or native driver compilation is required.
- A modern browser. Camera capture requires HTTPS or localhost and explicit browser permission.
- A Google AI key only for AI requests. Planning, reports, assets, telemetry and work orders work without a provider key.
- Optional Docker/Compose for container deployment.

Node's `node:sqlite` is experimental in Node 22 and may print an `ExperimentalWarning`. Tests cover the API surface used here; this does not change its upstream stability. See [Node SQLite documentation](https://nodejs.org/download/release/latest-jod/docs/api/sqlite.html).

## Quick start

```sh
git clone https://github.com/Realbizdigital/FactoryMind.git
cd FactoryMind
npm ci
```

Copy the environment example:

```sh
# macOS / Linux
cp .env.example .env.local
```

```powershell
# PowerShell
Copy-Item .env.example .env.local
```

For development, retain `APP_ORIGIN=http://localhost:9002` and use that exact browser address. `localhost` and `127.0.0.1` are different origins.

```sh
npm run db:migrate
npm run db:check
npm run dev
```

Open [http://localhost:9002](http://localhost:9002). **Capacity Planning** needs neither an account nor an AI key. The database CLI loads `.env.local`, then `.env`, without overwriting existing process environment variables. Data is also initialized lazily on the first backend request, but explicit migration before deployment is recommended.

Never commit `.env.local`, database files or backups. These are excluded by repository and container ignore rules.

## Create the first account

Registration is closed by default. The operator provisions access with an invitation:

1. Generate a random token locally:

   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

2. Set `FACTORYMIND_REGISTRATION_TOKEN` in `.env.local` to the result. It must contain at least 32 characters. Never use a `NEXT_PUBLIC_` variable.
3. Restart the application to load the new environment.
4. Open **Account / sign in**, choose **I have a registration invitation**, and supply name, email, password and invitation.
5. The UI creates an account and signs it in. REST registration alone does not create a session; API clients must then log in.
6. Clear the invitation and restart after provisioning if additional signup should close. Existing accounts/sessions remain usable.

Every account owns private records. There is no administrator role, organization membership, shared workspace or API permission to read another account. An invitation enables account creation; it is not a shared login.

Registration/password changes require 12-128 characters. Use a password manager. This release has no reset-email service or self-service account recovery; do not rely on those features.

## Configuration reference

| Variable                         | Default / example           | Purpose and constraints                                                                                                                                      |
| -------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `APP_ORIGIN`                     | `http://localhost:9002`     | Canonical HTTP(S) origin without path, query, fragment or credentials. Mutation requests must send this exact Origin. Public production hosts require HTTPS. |
| `FACTORYMIND_DB_PATH`            | `./data/factorymind.sqlite` | SQLite filename. Use an absolute path on a writable persistent local volume in deployment.                                                                   |
| `FACTORYMIND_REGISTRATION_TOKEN` | Empty                       | Empty disables signup. Otherwise at least 32 characters; generate random bytes.                                                                              |
| `SESSION_HOURS`                  | `8`                         | Fixed login session lifetime, integer 1-168. Changes apply to new sessions.                                                                                  |
| `AI_DAILY_LIMIT`                 | `100`                       | Shared per-account daily AI request count, integer 1-10000, resetting at midnight UTC.                                                                       |
| `GOOGLE_GENAI_API_KEY`           | Empty                       | Server-side provider key. Never expose using NEXT_PUBLIC_.                                                                                                   |
| `GEMINI_API_KEY`                 | Optional alias              | Installed plugin prioritizes this before GOOGLE_API_KEY and GOOGLE_GENAI_API_KEY.                                                                            |
| `GOOGLE_API_KEY`                 | Optional alias              | Another provider-supported alias. Set one key consistently.                                                                                                  |
| `PORT`                           | `3000` for production       | Production listening port; the dev script uses 9002.                                                                                                         |
| `HOSTNAME`                       | Container: `0.0.0.0`        | Production bind address.                                                                                                                                     |
| `NODE_ENV`                       | Managed by Next.js          | Production enforces HTTPS origins outside localhost.                                                                                                         |

Process environment takes precedence over dotenv files. Public deployments should use a secret manager. Obtain keys from [Google AI Studio](https://aistudio.google.com/apikey). Billing, model availability and provider data handling are external to this repository. The default model is `googleai/gemini-2.5-flash` in `src/ai/genkit.ts`.

## Using the application

### Browser-local reports

1. Create a capacity plan or finish an AI analysis.
2. Enter a report title and retain **This browser only** as the save destination.
3. Save explicitly, then open Reporting.
4. Filter by text, type, review state and inclusive UTC dates.
5. Mark reviewed, reopen, export matching rows or confirm deletion.

Only summaries and metrics are retained. Clearing site storage, changing browser profile or changing origin loses local access unless exported. Sample data is labeled and never saved into real history.

### Server workspace

1. Sign in and open **Server workspace**.
2. Register assets and maintain their metadata status.
3. Create work orders, optionally linked to an owned asset.
4. Enter numeric telemetry, or connect an authenticated HTTP integration.
5. Save summaries using **My server account**, or explicitly copy browser history.
6. Review server reports, export them and inspect audit events and budget usage.

UI lists show the newest 100 resources; recent telemetry shows 10 samples. The API provides further pages. Server CSV export includes all matching account reports up to the 5000-report account cap.

### Capacity formulas

Percentages become fractions for calculation:

```text
OEE = availability * performance * quality
Total units = floor(hours * 3600 * machines * availability * performance / cycle seconds)
Good units = floor(total units * quality)
Energy kWh = hours * machines * (availability * active kW + (1 - availability) * downtime kW)
Daily energy cost = energy kWh * tariff
Cost per good unit = daily energy cost / good units, or N/A when output is zero
```

Currency labels the entered tariff; there is no exchange conversion. Active power is assumed throughout available time, including speed losses and rejected output. No shared bottlenecks, demand charges, startup costs, material costs or maintenance costs are included. Relative change is N/A for a zero baseline.

### Live camera behavior

Camera permission is requested only after **Enable Camera**. Preview stays local until analysis is enabled. Analysis sends JPEG snapshots resized to a maximum dimension of 640 pixels. The next request starts five seconds after the previous completes.

A client session stops after 12 requests, on error, on camera stop, when the tab is hidden or on unmount. Late permission results are cleaned up and stale AI responses ignored. An already-submitted request can still complete and incur cost. Restarting the browser loop does not reset shared server limits.

## Backend and API

- Base path: `/api/v1`.
- Machine-readable contract: [docs/openapi.json](docs/openapi.json), served at `/api/openapi`.
- Detailed API examples and error/limit reference: [docs/API.md](docs/API.md).
- Send the configured Origin on every mutation, including CLI calls.
- Authentication is an HttpOnly session cookie; no bearer token or service-account mode is implemented.

| Resource    | Routes                                                                                            | Operations                                                            |
| ----------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Accounts    | `/auth/register`, `/auth/login`, `/auth/me`, `/auth/logout`, `/auth/logout-all`, `/auth/password` | Signup, sessions and password replacement                             |
| Reports     | `/reports`, `/reports/{id}`, `/reports/import`, `/reports/export`                                 | CRUD, replay-safe import and filtered CSV                             |
| Assets      | `/assets`, `/assets/{id}`                                                                         | Create/list/read/edit/retire                                          |
| Telemetry   | `/assets/{id}/telemetry`                                                                          | Batch ingestion and filtered listing                                  |
| Maintenance | `/work-orders`, `/work-orders/{id}`                                                               | Versioned work-order lifecycle                                        |
| AI          | `/analysis/fault`, `/analysis/optimization`, `/analysis/live`                                     | Validated, authenticated and budgeted provider calls                  |
| Planning    | `/planning/calculate`                                                                             | Account-authenticated calculation API; browser planning stays offline |
| Operations  | `/summary`, `/usage`, `/audit`                                                                    | Account counts, AI budgets and audit metadata                         |
| Probes      | `/api/health`, `/api/ready`                                                                       | Liveness and database readiness                                       |

Normal responses contain `{ "data": ..., "requestId": "..." }`. Errors contain `{ "error": { "code": "...", "message": "..." }, "requestId": "..." }`. Validation may include field errors. CSV is returned as text/csv; successful report deletion has an empty 204 response.

API responses use no-store caching, generated X-Request-ID, and nosniff. No permissive CORS is enabled. The public OpenAPI document is metadata with its own cache policy.

POSIX-shell example (on PowerShell use curl.exe/equivalent quoting, or Invoke-RestMethod):

```sh
curl -c /tmp/factorymind.cookies -H 'Origin: http://localhost:9002' -H 'Content-Type: application/json' -d '{"email":"operator@example.test","password":"YOUR_PASSWORD"}' http://localhost:9002/api/v1/auth/login
curl -b /tmp/factorymind.cookies 'http://localhost:9002/api/v1/assets?limit=50'
```

Cookie files contain authentication material; keep them out of the repository/logs. Treat 401 as requiring sign-in, 409 as reload/reconciliation, and 429 as backoff using Retry-After. Do not blindly retry paid AI calls.

## Authentication and authorization

- Passwords use asynchronous scrypt, fresh 16-byte salts and 64-byte derived keys. Versioned hashes persist; plaintext passwords do not.
- Session tokens contain 32 random bytes. SQLite stores their SHA-256 digests rather than the cookie value.
- Cookies use HttpOnly, SameSite=Lax and path `/`; HTTPS adds Secure. Expiry is fixed at login rather than sliding.
- A maximum of ten active sessions is retained per account. Logout revokes one; logout-all and password change revoke all.
- Unknown-account and incorrect-password login failures have the same public message. Unknown accounts still perform a derivation.
- Persisted global and email-digest limits throttle login. Forwarded IP headers are not trusted as an identity.
- Mutations require the configured Origin. Next.js server actions additionally retain framework origin protections.
- Every owned query scopes SQL by authenticated account ID. Foreign resource IDs return 404 rather than exposing another account.
- Client fields cannot assign userId, grant roles or create records for someone else.

Email ownership is not verified. Invitations are a provisioning control, not a full identity platform. Configure TLS, network protections, reverse-proxy policy and stronger identity integration where needed.

## Database and migrations

SQLite runs with foreign keys, WAL journaling, a five-second busy timeout and NORMAL synchronous mode. Use a local persistent disk. Unsupported network filesystems, ephemeral serverless filesystems and independently replicated files are outside this deployment model.

| Table               | Purpose                                                                        |
| ------------------- | ------------------------------------------------------------------------------ |
| `schema_migrations` | Ordered version/checksum pairs; changed applied migration text is rejected     |
| `users`             | Normalized unique email, name, password hash and creation time                 |
| `sessions`          | Token digests, account reference and expiry                                    |
| `reports`           | Summaries, metrics, review status, import ID, timestamps and version           |
| `assets`            | Equipment metadata, lifecycle status, timestamps and version                   |
| `telemetry`         | Account/asset samples with recorded/received times and numeric values          |
| `work_orders`       | Maintenance descriptions, optional asset, priority/status/due time and version |
| `audit_events`      | Account action, resource ID, timestamp and small metadata                      |
| `rate_counters`     | Persistent fixed-window counters and expiry times                              |

Migrations are checksum-verified SQL definitions in `src/server/database.ts`. Missing versions apply when opening the database; `npm run db:migrate` is the explicit deployment step. Never edit applied migration text. Add a new version and test fresh initialization plus upgrade from the prior schema.

Resource writes and their audit events share a transaction. Telemetry batches and report imports are atomic: a failing member rolls back earlier inserts. Password derivation/provider calls run outside write transactions. Prepared SQL values prevent client input from becoming executable query text.

## Backups, restoration, and retention

### Backup and integrity checks

```sh
npm run db:backup -- ./backups/factorymind-snapshot.sqlite
npm run db:check
```

Backup uses SQLite VACUUM INTO to produce a consistent copy including committed WAL content. Supply a new/empty filename; existing backup data is not silently overwritten. Protect copies like credentials and store them outside the application host according to your retention policy.

`db:check` opens the configured database read-only and runs PRAGMA integrity_check; it does not initialize or migrate it. Check a backup by setting FACTORYMIND_DB_PATH to its filename. An `ok` result does not replace a restore exercise or application-level checks.

### Restore runbook

1. Stop all database writers.
2. Preserve the active database and its WAL/SHM companions for rollback/diagnosis.
3. Select a verified consistent backup and place it at the configured absolute path with service-account ownership.
4. Do not combine a restored main file with unrelated old WAL/SHM files. Move the old database set aside together while stopped.
5. Run db:check against the restored file, then db:migrate for the deployed application version.
6. Start one instance and verify readiness, login, expected asset/report counts and a read-only workflow.
7. Retain rollback copies until restoration has been reviewed.

These are backup/integrity tools, not automatic disaster recovery or encrypted backup hosting.

### Retention maintenance

```sh
# Default: remove telemetry/audit older than 90 days,
# plus expired sessions and request windows.
npm run db:prune

# Explicit days, integer 1-3650
npm run db:prune -- 180
```

Pruning permanently removes selected old telemetry/audit rows. Back up first and verify the policy. Reports, accounts, assets and work orders are not pruned. No scheduler is installed; run maintenance through your controlled operations mechanism. Account caps prevent indefinite growth between runs.

## AI execution and budgets

All four UI AI server actions and all three REST AI routes require valid sessions. Directly invoking a server action does not bypass server quotas. Keyless offline planning remains public.

| Limit                           | Scope                                  | Reset / behavior                                |
| ------------------------------- | -------------------------------------- | ----------------------------------------------- |
| 6 AI requests/minute            | Per account across actions and REST    | Fixed epoch-minute windows                      |
| AI_DAILY_LIMIT, default 100     | Per account across all AI entry points | Midnight UTC                                    |
| 120 API requests/minute         | Authenticated account traffic          | Fixed minute windows; REST AI also uses AI caps |
| 10 login attempts/15 minutes    | Normalized email digest                | Known and unknown accounts                      |
| 60 login attempts/minute        | Whole backend database                 | Shared across login identities                  |
| 10 registration attempts/hour   | Whole backend database                 | Invitation still required                       |
| 5 password changes/15 minutes   | Per account                            | Includes invalid current-password attempts      |
| 12 live requests/client session | Browser loop                           | Supplements server caps                         |

Quota is reserved atomically before provider work. Provider failures consume the reserved request. Invalid payloads, missing sessions and unconfigured keys are rejected before provider reservation. Counters survive restarts and are shared by processes accessing the same file.

These limits count requests, not tokens or money. Media/output size and provider pricing affect real cost. There is no guaranteed provider timeout/cancellation, billing integration, durable job queue or distributed quota service. Use provider-side spending controls and monitor usage. Never remove quota rows to bypass deployment policy.

## Validation and concurrency

| Input / resource       | Limit                                                           |
| ---------------------- | --------------------------------------------------------------- |
| Report title / summary | 120 / 2000 characters                                           |
| Server reports         | 5000 per account                                                |
| Browser reports        | Newest 200 per browser/origin                                   |
| Browser import         | 1-200 validated records and bounded JSON body                   |
| Assets                 | 1000 per account                                                |
| Work orders            | 5000 per account; descriptions at most 4000 characters          |
| Telemetry storage      | 100000 samples per account before pruning                       |
| Telemetry batch        | 1-100 samples, each with 1-64 named finite readings             |
| Telemetry timestamp    | Past 366 days through five minutes in the future                |
| Telemetry values       | Finite numbers from -1e12 to 1e12                               |
| Pagination             | Limit 1-100; offset 0-10000                                     |
| Video action           | Non-empty MP4/WebM/QuickTime, at most 500000 bytes              |
| Live image             | JPEG/PNG/WebP base64 URI, at most 500000 characters             |
| HTTP JSON              | Endpoint-specific streamed byte limits, not just Content-Length |

PATCH and report DELETE requests require the last-read positive integer version. Edits increment it. Stale edits/deletes return 409 and preserve current data. Reload and reconcile rather than blindly retrying.

Optional report clientId values support replay-safe creation within an account: identical content returns the existing report; changed content under the same ID returns 409. Browser import uses original browser IDs as client IDs, so repeated exact imports do not duplicate reports. Existing server review state is not overwritten by another import.

Work orders follow `open -> in_progress -> completed`. Open/in-progress orders can cancel; completed/cancelled orders can reopen to open. Direct open-to-completed is rejected. Asset status is metadata (`active`, `maintenance`, `offline`, `retired`), never a hardware control command.

## Privacy and data locations

| Data                       | Location                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------- |
| Browser summary            | Browser localStorage until explicitly copied/exported/deleted                       |
| Server summary             | Account-owned SQLite report                                                         |
| Asset/work-order fields    | Account-owned database records                                                      |
| Submitted telemetry        | SQLite readings JSON, recorded time and received time                               |
| Video/live snapshot for AI | Request memory and Google AI processing; not stored by this app                     |
| Password                   | Temporary request/derivation memory; salted hash persists                           |
| Session token              | HttpOnly browser cookie; digest in SQLite                                           |
| Invitation                 | Server environment/provisioning request, not a stored user credential               |
| Audit                      | Event name, account/resource IDs, timestamp and small count/status/version metadata |

Database files/backups are not encrypted by this application. Use restricted permissions, encrypted volumes, protected backups and TLS. AI summaries may contain sensitive information; review before saving or exporting. CSV neutralizes leading spreadsheet-formula characters and quotes/escapes fields; recipients still need appropriate handling.

Application logs omit bodies, passwords, invitations, raw tokens, private provider exception messages, raw telemetry and report text. Proxy/infrastructure logging is outside this codebase and must be secured separately.

## Production deployment

Use one durable Node host or a container with a local persistent volume. Configure TLS termination and the exact public APP_ORIGIN. Do not expect ephemeral functions or independent replica files to share sessions, records or quotas.

```sh
npm ci
npm run db:migrate
npm run lint
npm run typecheck
npm test
npm run build
npm start
```

Set the production origin, for example `https://factorymind.example`, and an absolute database path owned by the service account. For a local production test use APP_ORIGIN=http://localhost:3000 and port 3000.

The start helper copies standalone static assets, loads local environment files, resolves the database path relative to the project root and launches the generated server. This preserves one data location across development, CLI and production. Direct standalone server invocation requires explicitly prepared assets/environment and an absolute database path.

Before upgrades, back up, test migrations on a copy, drain writers if needed, deploy, check integrity/readiness and retain rollback copies. No down-migrations are generated. An application refuses databases with a newer migration version; restore a compatible backup for rollback rather than launching an older binary against a newer schema.

## Docker Compose

```sh
# Configure .env.local before starting.
docker compose build
docker compose up -d
docker compose logs -f factorymind
docker compose ps
```

Compose maps port 3000, sets the local Docker origin to http://localhost:3000, and mounts named volume `factorymind-data` at /app/data. Adjust origin/network exposure for your TLS deployment. The non-root image creates the data directory with user-node ownership. Runtime env_file supplies secrets; none is built into the image.

```sh
docker compose down
```

Compose down retains named volumes by default. Do not add volume-removal flags unless intentionally removing persistent account data. The Dockerfile is multi-stage; .dockerignore excludes env files, databases, backups, dependencies, output and Git history. Container health calls database readiness. Docker execution must be verified where Docker is installed; it is unavailable in this development environment.

## Health checks and observability

| Probe               | Meaning                               | Response                                                                            |
| ------------------- | ------------------------------------- | ----------------------------------------------------------------------------------- |
| GET /api/health     | Process liveness; no DB/provider call | 200 status=ok and AI key presence flag                                              |
| GET /api/ready      | Open/migrate DB and execute a query   | 200 status=ready and schema version; generic 503 on failure                         |
| GET /api/v1/usage   | Account's reserved daily AI count     | used, maximum, remaining, UTC resetsAt                                              |
| GET /api/v1/summary | Account-owned persisted counts        | Assets, reports, awaiting review, open work orders and samples received in 24 hours |
| GET /api/v1/audit   | Account action metadata               | Paginated audit records                                                             |

AI key presence does not establish validity, provider reachability or available budget. Readiness initializes/migrates the configured database if needed; liveness does not.

Structured API logs include generated request ID, method, path, status and elapsed milliseconds. Failure logs include error class rather than private exception text. Capture stdout/stderr and correlate X-Request-ID in your deployment. No external error tracker, metrics exporter, tamper-proof audit service or alert scheduler is configured.

## Testing and CI

```sh
npm test
npm run test:backend
npm run typecheck
npm run lint
npm run format:check
npm run build
```

The suite combines React components, mocked-provider actions, camera lifecycle tests, deterministic planner/browser-storage cases and **real SQLite integration tests**. Backend tests use isolated in-memory databases or named temporary files. Cases cover passwords, revocation/expiry, account isolation, edit conflicts, Origin/body-size handling, transaction rollback, telemetry timestamps, maintenance transitions, persistent budgets, backup consistency and migration checksums.

Tests do not make paid AI calls or contact industrial hardware. Fixture emails/passwords are test-only. Do not run experiments against production data. Coverage targets specifically listed business-logic modules, not the entire product or industrial model validity. Inspect generated coverage output and assertions when changing boundaries.

GitHub Actions runs install, lint, formatting, typecheck, tests and build on push/PR. A separate advisory production-dependency audit may fail while upstream advisories remain; review it before deployment. Dependabot checks npm and Actions dependencies weekly. Passing functional checks does not establish a clean security audit.

## Commands

| Command                   | Purpose                                                 |
| ------------------------- | ------------------------------------------------------- |
| npm ci                    | Reproducible install from lockfile                      |
| npm run dev               | Turbopack development server, port 9002                 |
| npm run build             | Production compilation, lint and type checks            |
| npm start                 | Prepare/start standalone output                         |
| npm test                  | Full suite with selected coverage thresholds            |
| npm run test:backend      | Backend/readiness integration cases                     |
| npm run typecheck         | Strict TypeScript check                                 |
| npm run lint              | ESLint check                                            |
| npm run format            | Rewrite supported files with Prettier                   |
| npm run format:check      | Check formatting without changes                        |
| npm run db:migrate        | Initialize/apply checksum-verified migrations           |
| npm run db:check          | SQLite integrity check                                  |
| npm run db:backup -- PATH | Consistent copy to a new backup filename                |
| npm run db:prune -- DAYS  | Remove expired sessions/windows and old telemetry/audit |
| npm run genkit:dev        | Optional Genkit inspection server                       |
| npm run genkit:watch      | Optional watched Genkit development server              |

## Project layout

```text
src/app/                    Next.js routes, layouts, protected AI actions
src/app/api/v1/             REST route adapter
src/app/api/health/         Process liveness
src/app/api/ready/          Database readiness
src/app/api/openapi/        Public API specification
src/components/dashboard/  Planner, reports, account and operational workspace UI
src/components/ui/         UI primitives and split sidebar
src/hooks/                 Live session/camera and UI hooks
src/lib/                   Shared planner, browser-report schemas, HTTP client
src/server/                SQL, migrations, auth, limits, services, API router
src/ai/                    Genkit configuration, prompts, output schemas
src/test/                  Setup and isolated backend fixtures
scripts/                   DB operations and standalone start helper
docs/                      API reference, OpenAPI and quality notes
data/                      Ignored SQLite files created at runtime
backups/                   Ignored optional backup location
.github/                   CI and update automation
```

## Troubleshooting

| Symptom                       | Resolution                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 403 ORIGIN_REJECTED           | Match APP_ORIGIN scheme/hostname/port exactly; send Origin from CLI clients; restart after env changes                   |
| Signup disabled               | Set a generated invitation of 32+ characters and restart; blank intentionally closes signup                              |
| AI requires sign-in           | Sign in on the same origin; verify expiry/revocation                                                                     |
| AI returns 429                | Inspect usage and Retry-After; failed provider calls count; do not bypass quota policy by deleting counters              |
| Live loop stops after 12      | Expected client cap; review results and server usage before restarting                                                   |
| Readiness 503                 | Check Node version, permissions, persistent volume, free disk and migration checksums                                    |
| SQLITE_BUSY                   | Inspect concurrent writers and disk health; avoid long transactions, write-heavy replicas and unsupported network shares |
| Different dev/production data | Use an absolute DB path or provided npm-start helper; check cwd/env/volume                                               |
| Edit/delete returns 409       | Reload latest resource version and reconcile                                                                             |
| Browser CSV missing rows      | Export follows current filters; server and browser stores are separate                                                   |
| Import conflict               | Same client ID already has different content; preserve copies and resolve deliberately                                   |
| Browser storage unreadable    | Do not overwrite automatically; preserve/export site data before clearing                                                |
| SQLite module missing         | Use Node 22.13+; older runtimes lack the supported built-in interface                                                    |
| Integrity not ok              | Stop writes, preserve the database set, inspect storage and restore a verified backup                                    |
| Camera denied                 | Use HTTPS/localhost and explicit permission; microphone is never requested                                               |
| Standalone styles missing     | Use npm start or prepare static assets as Dockerfile does                                                                |

## Security and operational limits

This is a functioning account backend, not a complete enterprise identity service or industrial control platform. Before any sensitive/public deployment:

- Configure HTTPS, restricted invitations, provider spending controls, protected data volumes and tested backups.
- Use one durable SQLite host. High write volume, multiple hosts, shared organizations or advanced recovery need a separate database/deployment design.
- No MFA, SSO, verification email, password recovery, administrator console, service-account tokens, team role model, webhooks, notifications, distributed queue, socket streaming or industrial connector is implemented.
- Metric names/units are caller-defined. Numeric validation does not establish calibration, provenance or trusted sensor identity.
- Media is checked by declared type and size, not malware-scanned or semantically certified.
- Audit rows share the same database and are prunable; a database administrator can modify them. They are not a compliance-grade immutable ledger.
- Request counts do not ensure a monetary cap or cancellation of submitted work.
- Known upstream dependency advisories remain. Read the advisory audit job before deployment.
- Host filesystem access can reveal the database/environment; secure the deployment boundary and backup copies.

See [quality and remaining work](docs/quality.md). No external valuation multiplier, repository score, production uptime target or safety certification is asserted.

## Contributing and roadmap

Keep changes focused and include tests for behavior. Add forward migrations rather than rewriting applied history. Exercise ownership/concurrency failure paths for each resource. Keep API documentation and machine-readable contracts aligned with routes and validation.

Future increments include an external identity provider, recovery workflow, explicit organizations/roles, PostgreSQL, durable background jobs, provider timeout/cost accounting, content inspection, observability integrations and authenticated industrial connectors. Each needs its own design and tests; none is presented as already delivered.

GitHub displays the selected branch: PR changes are absent from the default branch until merged. Preserve focused commits when history visibility matters. Deployment is separate: merging source does not update an independently hosted app unless a deployment pipeline is connected.
