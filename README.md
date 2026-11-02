> Quick start: `docker compose up --build --wait`, then open http://localhost:9002. No environment file or external database is required for the default local stack; registration is disabled until configured. See [verification](docs/VERIFICATION.md) and [environment/secrets](docs/ENVIRONMENT.md).

# FactoryMind

FactoryMind is a TypeScript/Next.js application for factory capacity planning and persistent operational record keeping. It combines an offline capacity planner, opt-in reports, an asset registry, numeric telemetry ingestion, maintenance work orders and private account workspaces.

**Factory visuals and dashboard KPIs are simulations.** FactoryMind does not connect to production machinery or execute control commands. Its backend stores real account records; capacity calculations are estimates based on user-entered assumptions.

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
- [Request limits](#request-limits)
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

| Capability              | What works                                                                                                                                                                                      | Boundary                                                     |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Dashboard               | Factory animation, sample KPI cards and production chart                                                                                                                                        | Illustrative, not live measurements                          |
| Capacity planner        | Baseline/scenario comparison of good output, OEE, energy and energy cost                                                                                                                        | Assumptions, not a measured forecast                         |
| Line planner            | Serial-line bottleneck, utilization, balance efficiency, takt time and demand gap                                                                                                               | Steady state; no buffers, changeovers or variability         |
| Browser reports         | Named summaries, filters, review/reopen, confirmed deletion, CSV export                                                                                                                         | Newest 200 records per browser profile/origin                |
| Server reports          | Private persistence, pagination, versioned edits, imports, CSV                                                                                                                                  | Account-owned; no organization/team sharing                  |
| Assets                  | Create, list, read, edit and retire equipment records                                                                                                                                           | Does not connect to machinery                                |
| Telemetry               | Authenticated HTTP ingestion, summaries, outlier screening and drift trends                                                                                                                     | No MQTT, OPC UA, socket stream or automatic collector        |
| Work orders             | Typed maintenance records with lifecycle times and MTTR/MTBF reliability indicators                                                                                                             | No physical execution, notifications or spare-parts system   |
| Work requests           | Problem reports from every role, viewers and API tokens included; duplicate guard; triage into a linked work order or a decline with a reason                                                   | No e-mail to reporters; no photos or attachments             |
| Work assignment         | Crafts; technicians (members or contractors) with crafts and weekly hours; assignee, craft and estimate on work orders; My work per member                                                      | No shift rosters, leave calendars or certifications          |
| Capacity and levelling  | Scheduled weeks on work orders; each week's load per craft, technician and crew; backlog in crew-weeks; levelling within capacity, previewed first                                              | Flat weekly hours; no shift calendars or multi-week jobs     |
| Service levels          | Response and resolution targets per priority; clocks and badges on reactive work orders; each breach recorded and sent once; compliance reports                                                 | Wall-clock hours; no business calendars or pauses            |
| Lockout/tagout          | Isolation procedures on assets; permits to work that hold work until every point is isolated, and until restored and closed; printable permits                                                  | Records only; locks nothing; no electronic signatures        |
| Asset criticality       | Consequence (safety, environment, production, cost) and likelihood scores per asset; risk and class A/B/C; class-based default priority; risk matrix                                            | Scores are judgements; no FMECA or failure-mode detail       |
| Schedules               | Recurring preventive/inspection plans that open due work orders idempotently                                                                                                                    | Runs on request or from your scheduler; no background job    |
| Usage-based maintenance | Work orders opened from telemetry counters (run hours, cycles) at each service interval, with lead, skips and counter-reset handling                                                            | Counters must be reported as telemetry readings              |
| Asset hierarchy         | Site-to-component trees up to six levels; subtree status totals and backlog filters                                                                                                             | No drawings, BOMs or location maps                           |
| Checklists              | Ordered steps per work order; required steps gate completion; schedule templates                                                                                                                | Single-account sign-off; no electronic signatures            |
| Failure analysis        | ISO 14224-style problem, cause and remedy codes with downtime on work orders; Pareto of failure modes, causes and bad-actor assets with cost                                                    | No fault trees or root-cause workflows                       |
| Life data analysis      | Weibull fits of failure lives by asset, equipment type or failure mode; wear-out, random or infant-mortality verdict; cheapest replacement age                                                  | Lives are time in service between orders, not runtime        |
| Reliability growth      | Crow-AMSAA trend of failures over operating hours by asset, equipment type or workspace; MTBF now, projected failures, change point                                                             | Operating hours are time in service, not runtime             |
| Asset health            | One 0-100 index per asset from alerts, unusual readings, failures, preventive compliance, open work and telemetry freshness, with bands, drivers and a 30-day trend; fleet ranking, worst first | Weighted rules over saved records, not a failure prediction  |
| Webhooks                | Signed HTTPS events for alerts, work orders, work requests, reorder needs and purchase-order receipts; retries, delivery log, SSRF protection                                                   | Single-instance delivery; no Slack/Teams formatting          |
| Alerts                  | Threshold rules on telemetry, deduplicated alert lifecycle, optional work orders                                                                                                                | Evaluated on ingestion; no notifications or safety system    |
| Production/OEE          | Recorded runs, measured OEE with A/P/Q, time-loss breakdown and downtime Pareto                                                                                                                 | Entered or integrated counts; not read from machines         |
| Energy performance      | Energy per good unit by day and week from meters or power and production runs; baseline regression, savings with interval, CUSUM, flags                                                         | UTC days; output is good units only; no other drivers        |
| Inventory               | Spare parts, stock ledger, moving average cost, reorder points and suggestions net of open orders                                                                                               | No supplier catalogue, price lists or invoices               |
| Purchasing              | Purchase orders drafted from reorder suggestions, placed, received into stock at the ordered cost, partly received or cancelled                                                                 | No supplier portal, approvals or e-mail to suppliers         |
| Stock optimisation      | ABC/XYZ classes from the stock ledger; reorder points for a service level (normal or Poisson) and economic order quantities; apply reviewed ones                                                | One lead time and cost set per analysis; no pack sizes       |
| Spreadsheet import      | Assets (as a tree, parents by path) and spare parts with opening stock from CSV; dry-run preview with per-row issues, all-or-nothing apply, templates                                           | 1,000 rows per file; comma-separated CSV only; never deletes |
| Maintenance cost        | Parts and labor booked to work orders; cost by order, asset and maintenance type                                                                                                                | Recorded costs and rates; not an accounting system           |
| Maintenance scorecard   | 14 KPIs (SMRP where defined) for a month or quarter against the one before, with trend, target band and status; printable                                                                       | Derived from recorded work and schedules; fixed target bands |
| Accounts                | Invited registration, hashed passwords, TOTP two-factor authentication with recovery codes, session list and remote sign-out, password change                                                   | No verification email, recovery email or SSO                 |
| Teams                   | Shared workspaces with admin, planner, technician and viewer roles; one-time invitations; per-member audit attribution; optional mandatory two-factor                                           | One workspace per owner account; no SSO or SCIM provisioning |
| Audit stream            | Audit chain in order from a cursor as JSON, NDJSON or CEF for a SIEM; a reference collector that verifies the chain as it reads                                                                 | Pull only, no syslog push; members get no hashes             |
| Security posture        | Ranked findings with fixes for owners and admins: two-factor coverage, token, webhook, secret and invitation hygiene; score and grade                                                           | Point-in-time and read-only; no alerts or enforcement        |
| Operations              | Migrations, readiness, backup/integrity/prune CLI, audit, opt-in Prometheus metrics                                                                                                             | Single-host persistent SQLite, not horizontal scaling        |
| Data portability        | Account JSON export of every owned record (bounded telemetry and audit history)                                                                                                                 | Export only; no import of the export format                  |
| HTTP caching            | Strong ETags with 304 revalidation on every read but file downloads; If-Match updates and deletes of every versioned record, 412 on a stale version                                             | Private caches only; no Last-Modified or range requests      |

## Architecture

```mermaid
flowchart TD
  Browser[React dashboard] --> Local[Browser-local report storage]
  Browser --> Planner[Offline capacity calculations]
  Browser --> API[Next.js REST API /api/v1]
  API --> Auth[Sessions and account ownership]
  Auth --> Services[Reports / assets / telemetry / work orders]
  Services --> DB[(SQLite)]
```

The backend runs in the same Next.js Node application. Thin route handlers adapt HTTP to independently testable services. SQL uses prepared parameters. Write services use short synchronous SQLite transactions; password derivation occurs outside write transactions.

Browser and server reports are separate destinations. Existing local history is never silently uploaded or removed. The server workspace provides an explicit import action.

## Published private releases

Tagged releases are available on the [GitHub releases page](https://github.com/Realbizdigital/FactoryMind/releases). Each release tag publishes `ghcr.io/realbizdigital/factorymind:<tag>` (for example `v0.9.0`); repository access and package read access are required. Authenticate to GHCR through Docker's credential helper, then pull the image. For a pinned deployment, use the immutable reference in the release's `image-digest.txt` instead of a mutable tag.

Release assets include the database CLI, its license and `SHA256SUMS`. Download them into the same directory and verify with `sha256sum --check SHA256SUMS` before use. Release CI pulls the uploaded image by digest and checks its version/source labels. This publishes software artifacts; running a production host, configuring HTTPS and protecting persistent data remain operator responsibilities.

## Requirements

- **Node.js 22.13.0 or newer** and npm. CI covers Node 22 and 24 on Linux and Node 24 on Windows; Docker uses Node 22.
- A writable **persistent local filesystem**. SQLite is built into Node; no external database installation or native driver compilation is required.
- A modern browser.
- Optional Docker/Compose for container deployment.

Node's `node:sqlite` is experimental in Node 22 and may print an `ExperimentalWarning`. Tests cover the API surface used here; this does not change its upstream stability. See [Node SQLite documentation](https://nodejs.org/download/release/latest-jod/docs/api/sqlite.html).

## Quick start

A ready-made development container is described in [.devcontainer](.devcontainer/README.md); it installs Node.js 22 and dependencies and migrates a local database. Otherwise:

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

Open [http://localhost:9002](http://localhost:9002). **Capacity Planning** needs no account. The database CLI loads `.env.local`, then `.env`, without overwriting existing process environment variables. Data is also initialized lazily on the first backend request, but explicit migration before deployment is recommended.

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

| Variable                         | Default / example           | Purpose and constraints                                                                                                                                                           |
| -------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_ORIGIN`                     | `http://localhost:9002`     | Canonical HTTP(S) origin without path, query, fragment or credentials. Cookie-authenticated mutation requests must send this exact Origin. Public production hosts require HTTPS. |
| `FACTORYMIND_DB_PATH`            | `./data/factorymind.sqlite` | SQLite filename. Use an absolute path on a writable persistent local volume in deployment.                                                                                        |
| `FACTORYMIND_REGISTRATION_TOKEN` | Empty                       | Empty disables signup. Otherwise at least 32 characters; generate random bytes.                                                                                                   |
| `SESSION_HOURS`                  | `8`                         | Fixed login session lifetime, integer 1-168. Changes apply to new sessions.                                                                                                       |
| `PORT`                           | `3000` for production       | Production listening port; the dev script uses 9002.                                                                                                                              |
| `HOSTNAME`                       | Container: `0.0.0.0`        | Production bind address.                                                                                                                                                          |
| `NODE_ENV`                       | Set by the runtime          | Production enforces HTTPS origins outside localhost. `npm run dev` runs in development, Vitest in test, and builds, `npm start` and the container in production.                  |
| `CI`                             | Set by the CI provider      | Makes browser tests reject focused tests and retry once.                                                                                                                          |

Process environment takes precedence over dotenv files. Use a secret manager for production account provisioning. `CI` and `NODE_ENV` are set by the runtime, so leave them out of env files; [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md) lists every variable, including secret files and test-runner controls.

## Using the application

### Browser-local reports

1. Create a capacity plan.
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
7. Use the attention cards to identify overdue/critical work, upcoming deadlines, unscheduled maintenance and assets without telemetry recorded in the past 24 hours. Cards cover the entire account, even when the list only shows its newest 100 records. See [maintenance filters and indicator definitions](docs/API.md#maintenance-attention-and-telemetry-freshness).

UI lists show the newest 100 resources; recent telemetry shows 10 samples. The API provides further pages. Server CSV export includes all matching account reports up to the 5000-report account cap.

### Work requests

Everyone in a workspace, viewers included, can report a problem in the **Work requests** panel: a few words, the equipment if known, where it is, how urgent and what they noticed, then **Report problem**. The request gets a number (WR-000001) and waits for triage, most urgent first, with the reporter's name. If an open request for the same equipment with the same title (ignoring case and punctuation) was reported in the last day, the report is refused with that request's number, so ten operators reporting one fault open one request; a reporting-only API token, which cannot read requests, is told only that the problem is already reported. Technicians, planners, admins and the owner choose a work order priority (urgent requests suggest high, normal medium, low low) and **Accept**, which opens a corrective work order linked to the request, or give a reason and **Decline**. Viewers see the queue and the decisions but cannot make them. **Accepted and declined requests** lists the 50 newest decided requests with who decided and why. Integrations can report with an API token that holds `requests:write`. An account keeps 1,000 open and 10,000 requests in all, and each person or token can report 30 times an hour. See the [rules and errors](docs/API.md#work-requests).

### Crafts, technicians and My work

Planners, admins and the owner set up who does what in the **Crafts and technicians** panel. Add the crafts work is planned by (Mechanical, Electrical, Instrumentation, or any name up to 60 characters; 50 per workspace), then add technicians: the owner or a member of the workspace, chosen by name, or a contractor named in the form, with the crafts they hold and the hours they are available each week. Each technician shows how many open work orders they carry and the hours estimated for them. Retire a craft or deactivate a technician when they are no longer used; they stay on the work they are already on. A member who leaves the workspace or is removed is deactivated automatically.

Work orders take an assignee, the craft the work needs and an estimate in hours, when they are created or later under **Assignment for** each order. Only active technicians can be given new work, and work that names a craft goes only to someone who holds it, so the list shows each technician with their crafts. The assignee can change while the order is open or in progress; reopen finished work first, so the record of who did it stays. Assigning is audited and can be sent to a `work_order.assigned` webhook, for example to notify the technician.

**My work**, at the top of the server workspace, lists the orders assigned to you in this workspace, most urgent first: by priority, then due date, then age. Technicians and above start and complete them from there; viewers who are technicians see their list read-only. Integrations read the same queue at GET `/my-work`, and filter work orders by `assigneeId` and `craft`. See the [rules and errors](docs/API.md#assigning-work).

### Weekly load and schedule levelling

Each work order can be planned into an ISO week (2026-W46, Monday to Sunday in UTC) when it is created or under **Assignment for** the order. Maintenance schedules and usage-based plans can give the orders they open a craft and an hours estimate, under **Planned work** and **Service work** on each plan, so preventive work counts as load from the moment it is generated.

The **Weekly load and levelling** panel sets, for the current week and the three after it, the hours each craft, each technician and the whole crew have against the estimated hours of open work scheduled in each week. A technician's weekly hours are shared equally among the crafts they hold, so a multi-skilled person is never counted twice; work with no particular craft can go to anyone in the crew. An overloaded week is highlighted and says by how much. Below the tables are the unscheduled backlog, in hours and in crew-weeks (how many weeks the whole crew would need to clear it), and what needs attention: crafts nobody has hours for, work without an estimate, work assigned to inactive technicians and work still planned in a week that has ended.

Technicians and above can choose 1-12 weeks and **Preview levelling**. Levelling takes open work with an estimate, most urgent first (priority, then the criticality class of the order's asset, then due date, then age), and places each order in a week where its craft, its assignee and the crew still have the hours: it keeps the week an order already has when it fits and is not after the due date, otherwise it takes the earliest week with room before the due date, and only then a later one. Work in progress, work without an estimate and work assigned to inactive technicians stay where they are. The preview lists what would move, what cannot be placed and why, and the load afterwards; **Apply levelled schedule** writes exactly that preview, or refuses if the work has changed in the meantime. Every moved order is audited. Integrations read the board at GET `/planning/capacity` and level with POST `/planning/schedule/level`. See the [rules and limits](docs/API.md#weekly-maintenance-schedule).

### Service-level targets

Under **Service-level targets**, planners, admins and the owner set, for each priority, how many hours reactive work may take from being opened to being started (response) and to being completed (resolution); everyone else sees the targets in words. Hours run around the clock. Corrective and unclassified work orders opened afterwards carry the targets of their priority; preventive and inspection work is measured against its due date instead. Each order, in the work order list and in My work, shows a badge per target: on track, at risk in the last quarter of the target, breached once the due time passes, or met when the work was started or completed in time. Changing an order's priority re-times clocks that are still running, counted from when the order was opened, but never moves or removes a breach, and reopening finished work does not restart a clock. Reclassifying reactive work as preventive or inspection, or moving it to a priority without targets, stops its running clocks and is recorded in the audit log with the clocks it stopped; once the work has missed a target it stays reactive, and its priority keeps a target for every clock still running.

A missed target is recorded once, as the audit event `work_order.sla_breached` and a webhook event of the same name, whether the server notices it when someone reads the work orders, when the order is changed or in the background as the due time passes. **SLA compliance** reports, for the last 30, 90 or 365 days and one asset or all, how many response and resolution targets were met, by priority, by the month the work was opened and by asset, with the median and 90th-percentile hours to start and to complete. Integrations set targets with PATCH `/sla/targets/{priority}` and read compliance at GET `/reports/sla`. See the [rules](docs/API.md#service-level-targets).

### Lockout/tagout and permits to work

Equipment with hazardous energy gets an **Isolation procedure** in the asset registry: planners, admins and the owner list, in the order they are applied, the points where its energy is isolated (electrical, pneumatic, hydraulic, thermal, chemical, mechanical or gravity), with where each one is, how to isolate it and how to verify that it is. Up to 30 points; reorder or remove them while no permit on the asset is in force.

Once an asset has a procedure, its work orders start only under a permit to work. A planner issues it from **Permit to work for** the order, which copies the procedure. Technicians and above then record each point applied and verified, in order, under the name on the lock and tag, and the order can start once every point is. While the permit is in force the work cannot be completed or moved to another asset: record each point removed, last first, and a planner closes the permit before the work is completed. Cancelling work under a permit ends the permit too, so, like closing it, it needs every point recorded removed and a planner or above. Reopened work needs a new permit. Every step is audited under the account that recorded it; the name on the lock stays out of the audit log. The rule holds for every way work is opened (by hand, from a request, a schedule, a usage-based plan or an alert) and is enforced by the database itself as well as by the API.

**Permits in force** lists the equipment isolated for work right now, and My work says for each order whether its permit allows it to start. **Print** opens a permit laid out for paper, with what has been recorded and blanks for the rest and for the issuer's, the person in charge's and the hand-back signatures. These records support your site's lockout/tagout practice; they do not lock anything, and the locks, tags and people who check them remain what keeps equipment safe. Integrations use `/assets/{id}/isolation-procedure` and `/permits`. See the [rules and errors](docs/API.md#lockouttagout-and-permits-to-work).

### Asset criticality

Each asset in the registry has a **Criticality** panel. Planners, admins and the owner score what a failure of the asset would do to safety, the environment, production and cost, each from 1 (negligible) to 5 (catastrophic), and how likely a failure is, from 1 (rare) to 5 (almost certain), with a note on the basis for the scores. The worst consequence times the likelihood is the asset's risk, from 1 to 25, so equipment that could hurt someone is as critical as its safety score says. A risk of 15 and above is class A, 8 to 14 class B and below 8 class C; everyone sees the class on the asset, on its work orders, in the levelling preview and on its permits (as it was when the permit was issued). Reassessing replaces the scores, and every assessment is kept in the audit log.

The class sets the priority new work takes when nobody chooses one: A high, B medium and C low, so the order's service-level targets follow from it. New work orders default to **From the asset's criticality**; a work request is accepted at the more urgent of the priority its urgency suggests and the one its asset's class sets, and the triage form suggests exactly that. Within one priority, levelling plans work on class A assets before class B and C. **Asset criticality** draws the risk matrix of the assets in service once one is assessed, with the assets of each class and those not yet assessed. Integrations assess with PATCH `/assets/{id}/criticality`, read the matrix at GET `/reports/criticality` and filter assets, work orders and the failure Pareto with `riskClass`. See the [scale and rules](docs/API.md#asset-criticality).

### Maintenance scorecard

**Maintenance Scorecard** in the sidebar puts the standard maintenance KPIs on one page for the active workspace, for every role. Choose a month or a quarter and one of the last 12 months or 8 quarters; the current one is shown to date and compared with the same days of the one before, a finished one with the whole period before it. Work management covers planned and reactive work, PM compliance, schedule compliance, the backlog in crew-weeks and its age, and response time; equipment reliability covers mean time to repair, mean time between failures and OEE; then come maintenance cost (with tables by type and by asset) and stores: inventory value, turns and stock-outs. Each metric shows its value, the previous value, the trend, its target and a status of on target, watch, off target or no data, with its definition, the SMRP metric it follows where one exists, the figures behind it and why a value is missing. Targets are reference points from common practice: repair time, failure interval, cost and stock value are judged by their change from the previous period, because the right level depends on the plant. **Print scorecard** prints the page without the dashboard around it. Planned and reactive work, schedule compliance and the backlog follow the estimates and scheduled weeks of work orders and the weekly hours of the technicians, so they need work planned in the **Weekly load and levelling** panel or on each order; response time runs from the service-level response clock and is judged against each priority's response target. Each person or API token can open 20 scorecards a minute. See the [definitions, targets and what each figure rests on](docs/API.md#maintenance-kpi-scorecard).

### Weibull life analysis

The **Weibull life analysis** panel in the server workspace tells whether an asset, a pooled equipment type or one failure mode is wearing out, failing at random or suffering infant mortality. Choose the scope, optionally a problem code and the window, then select **Analyse life data**. Lives run between completed corrective orders (or orders with a problem code) and preventive replacements, each assumed to restore the asset as good as new; preventive replacements and the time since the last repair count as suspensions. The panel shows the shape β, scale η, the probability plot and its R², MTTF and B10 life, with a plain-language reading: β above 1.05 means wear-out, where time-based replacement can pay off; near 1 or below, it does not. Enter the cost of a planned replacement and of a failure (repair, lost output and secondary damage) to get, for wear-out only, the replacement age with the lowest cost per hour, the saving against running to failure and, for a single asset, a button that creates a preventive schedule at that interval in whole days when it is at least a day. At least 3 failures are needed and 10 before the maximum likelihood estimate becomes the headline. Failures logged at almost the same age (one event recorded as several failures) or a shape outside 0.1-20 give no fit and no interval, and the reading says why, rather than a wear-out verdict the data cannot support. See the [method and its limits](docs/API.md#weibull-life-analysis).

### Reliability growth

The **Reliability growth** panel tells whether failures are becoming rarer as the plant builds up operating hours, or more frequent, and what to expect next. Choose the whole workspace, an equipment type or one asset, optionally a problem code, the window (the whole history by default), the confidence level and the projection horizon, then select **Analyse reliability growth**. Failures are counted exactly as in the Weibull analysis, and the operating hours of all assets in scope are added up on one clock, so a new asset adds hours as well as failures and does not read as a trend. The panel shows the Crow-AMSAA shape β with its confidence interval and the trend it supports (improving when the interval lies below 1, deteriorating when it lies above, steady when it includes 1), the instantaneous MTBF now against the average over the history, the failures expected over the horizon from the assets in service, a goodness-of-fit check, and the cumulative failures on log-log axes, where the fitted line is straight with slope β. When the history splits markedly better in two, after a redesign or a new maintenance regime for example, the panel shows the change point and both segments and takes the current rate and the projection from the later one; a burst of failures at one moment, such as an outage logged on every asset, is not taken for a new trend. At least 3 failures are needed. See the [method and its limits](docs/API.md#reliability-growth).

### Asset health

The **Worst assets** card in the server workspace lists the five assets in service with the lowest health index, each with what costs it the most points and how it moved over 30 days, and counts the fleet in the good (80 and up), watch (60-79), poor (40-59) and critical (below 40) bands. Each listed asset also shows its criticality class, so a poor score on a class A asset stands out. The asset registry shows each asset's badge beside its class; **Show health** opens its breakdown. The index weighs six components scored 0-100: active alerts (25%), unusual readings in the last 7 days (15%), failures over the last year (20%), preventive work done on time over 90 days, less work now overdue (15%), open work by its age, the service-level targets it has missed and the scheduled weeks it has outrun (15%), and how recently telemetry arrived (10%). A component without data, such as telemetry for an uninstrumented asset, is left out and its weight shared among the others, and an unacknowledged critical alert holds the index at 59 or below. The ranking reads every asset's recent records, so it is calculated when the workspace opens and on **Refresh health**, not after every change; badges cover the 100 lowest-scoring assets, and each person can calculate health 20 times a minute. Integrations read `/assets/health` and `/assets/{id}/health` with assets, alert, telemetry and work-order read permissions; a token bound to one asset can read that asset's health. See the [components and their formulas](docs/API.md#asset-health-index).

### Spare parts and purchase orders

The **Spare parts inventory** panel lists each part with its stock, average cost and status: **Reorder N** when it needs ordering, **N on order** when placed purchase orders cover it. Its note names the parts at or below the reorder point that still need ordering, and separately those already covered. In the **Purchase orders** panel, enter a supplier and select **Draft order from reorder suggestions** to draft one order for every part that needs ordering, at its suggested quantity and current average cost. A part needs ordering when its stock plus what is on order is at or below its reorder point, and the suggestion lifts it above: whole reorder quantities, or the gap plus one unit when no reorder quantity is set. Parts already on an open draft are left out of the next reorder draft and named in the message, so two planners drafting at once do not order the same need twice. Open an order to change the supplier details, quantities and unit costs, remove lines or add parts while it is a draft, then **Place order**; placing is refused for a part that another placed order already lifts above its reorder point. When goods arrive, open the order, adjust the quantity received for each line (it starts at the outstanding quantity) and **Post receipt**: stock rises and the average cost moves exactly as for a manual receipt, and the order becomes partly received or received. A receipt is posted against the order as it was shown, so a double click or a retried request cannot receive the delivery twice. **Cancel** closes an order; for a partly received one, the stock already received stays and only the rest is closed. Orders can hold 200 lines; an account keeps 200 open orders and 10,000 in all. See the [rules and errors](docs/API.md#purchase-orders-and-receiving).

### Spare-parts stock optimisation

The **Spare-parts stock optimisation** panel replaces reorder points typed in by feel with ones worked out from what work orders actually used. Choose how much history to read (12 to 36 months by month, or 26 to 104 weeks by week), the supplier lead time, the service level (the chance that a replenishment arrives before stock runs out), the cost of placing an order and the yearly cost of holding stock as a percentage of the unit cost, then select **Analyse spare-parts stock**. Parts are classed A, B or C by annual usage value (A holds the first 80% of the value, B the next 15%) and X, Y or Z by how steady their demand is, and a small table counts the parts in each combination: AX parts deserve the tightest control, CZ parts the least. Each part shows its demand per period, the demand expected over the lead time, its reorder point and reorder quantity now and recommended, the service level each gives and whether it would need ordering afterwards. The reorder point covers the lead-time demand plus safety stock, from the normal approximation or, for slow movers counted in whole units, a Poisson model; the reorder quantity is the economic order quantity, which balances ordering against holding cost. Parts with less than six whole periods of history or no demand get no recommendation and keep their settings, since an insurance spare may rarely be used.

Technicians and up, who may edit parts, tick the parts to change or **Select every change shown**, choose to write reorder points, quantities or both, and apply them with **Apply to N selected parts**. The recommendations are worked out again on the server exactly as shown, and a part that moved since the analysis is refused, so analyse again. Parts that now need ordering are announced like any other and appear in the next draft from the reorder suggestions under **Purchase orders**. Each person or API token can run 20 analyses a minute. See the [method and its limits](docs/API.md#spare-parts-stock-optimisation).

### Energy performance

The **Energy performance** panel reports energy performance indicators as ISO 50001 and ISO 50006 describe them: energy per good unit, and energy against a baseline model of what the output needed, so a saving shows even when production changed. Report each meter as telemetry, either a cumulative energy counter (for example `energy_kwh`, read hourly, or at least daily) or power samples in kW at least every two hours, and record production runs with their good units. Choose the metered assets, whose energy is added up, and the asset whose runs count as output (the last station of a line, so units are not counted at every machine; by default the metered assets themselves), the reading key and kind, the prediction interval and the two periods, then select **Analyse energy performance**. By default the reporting period is the four weeks to yesterday, the last whole UTC day, and the baseline the eight weeks before it; a baseline needs 10 days whose readings cover all 24 hours on every meter, with output that varies.

The baseline fits a straight line of daily energy against good units: its intercept is the base load of a day without production and its slope the energy of one more good unit. The panel shows energy per good unit in both periods and what the model expects, the energy saved (or used beyond expectation) with its interval, R², a chart of each day's energy per good unit against the model's expectation with the days outside the prediction interval marked, the CUSUM of actual less expected energy, which ends the baseline at 0 and falls steadily while savings last, and weekly figures. A counter that drops, after a meter replacement or a controller restart, is treated as a reset, as in usage-based maintenance, and the stretch across it is left out rather than counted negative; so are long gaps between readings, and a day with part of it missing is left out of the comparison rather than understated. Treat the expected values with care when R² is below 0.75 or production lies outside the baseline's range. Pruning removes telemetry older than its retention window (90 days by default), so keep that window longer than the two periods together. Each person or API token can run 20 analyses a minute. See the [method and its limits](docs/API.md#energy-performance-indicators).

### Spreadsheet imports

Onboarding a plant from spreadsheets uses the **Import from a spreadsheet** panel in the server workspace. Choose **Assets** or **Spare parts**, download the template, fill it in and save it as comma-separated CSV ("CSV UTF-8" in Excel), then upload the file or paste its text and select **Preview import**. Nothing changes yet: the preview lists every row as create, update, no change or has issues, with the columns an update changes and each issue next to its row, highlighted. Fix the sheet and preview again until there are no issues (**Download issues as CSV** helps with long files), then **Apply import**, which makes exactly the previewed changes in one step, or none at all if those assets or parts changed in the meantime, in which case the panel previews again.

Assets are matched by their place in the tree: the `parent` column is a path such as `Plant / Line 1`, and a row updates the asset with that name there or creates it, parents before children whatever the order of the rows. An import never moves or deletes an asset. Parts are matched by SKU, and `initial_quantity` becomes the opening stock of a new part; the stock of existing parts only changes through receipts, issues and counts. Blank cells keep what is stored, so re-importing a file changes nothing. Planners and admins import assets; technicians and up import spare parts. Each file takes up to 1,000 rows, and each person or API token can apply 30 imports an hour, up to 120 for the workspace. See the [columns, rules and errors](docs/API.md#csv-imports).

### Audit stream for security monitoring

Security teams can feed the audit log to a SIEM from GET `/api/v1/audit/stream`. Create an API token with only `audit:read` on the owner's account, and point a collector at the stream: it asks for the events after the last position it read and receives them in chain order, as JSON, as one JSON record per line (NDJSON) or as CEF lines for SIEMs that expect ArcSight's format, each with its sequence number and the hashes that link it to the event before. Positions it may not see come as gaps, `pruned` for history removed by retention and `withheld` for events hidden from the caller, so a missing sequence number always means a deleted event. `scripts/audit-collector.mjs` is a ready collector with no dependencies beyond Node.js: run it from a scheduler with the token in `FACTORYMIND_TOKEN`, a state file and an output file for the SIEM's shipper. It checks every position, link and hash as it reads, keeps the position and hash it reached, and exits 1 naming the first problem when events were altered, deleted, truncated or pruned behind its back; treat that as a security alert. Planners and admins can read the stream too, but like GET `/api/v1/audit` it withholds the owner's sign-in, two-factor, token and webhook events, and it gives them no hashes, which would let them test guesses about what was withheld; so a member's collector checks positions only. Each token or person can read 30 pages of up to 1,000 events a minute. See the [records, the checks and a worked example](docs/API.md#audit-stream-for-security-monitoring).

### Security posture

Owners and admins see a **Security posture** panel on the account page: a score out of 100, a grade from A to F and the findings ranked by severity, each saying what was found and how to fix it. It covers two-factor authentication for the owner and members, unused, broad and expiring API tokens, webhooks disabled by failures or with old or unreadable signing secrets, secrets stored without encryption, lingering and admin invitations, the owner's session count and audit events from before the hash chain. Select **Refresh security posture** after fixing something. Some fixes belong to the server operator, such as setting the encryption key or pruning old audit history; those findings say so. The report never contains secrets and names the owner's API tokens and webhooks only to the owner. The owner's own two-factor and session checks, and the owner's two-factor seeds among unencrypted secrets, are shown to the owner only, as the audit log keeps the owner's sign-in events from admins. See the [checks and scoring](docs/API.md#security-posture).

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

## Backend and API

- Base path: `/api/v1`.
- Machine-readable contract: [docs/openapi.json](docs/openapi.json), served at `/api/openapi`.
- Detailed API examples and error/limit reference: [docs/API.md](docs/API.md).
- Send the configured Origin on every mutation, including CLI calls.
- Browser authentication uses an HttpOnly session cookie. Integrations use scoped, expiring, revocable Bearer API tokens created by an authenticated account.

| Resource    | Routes                                                                                                                                        | Operations                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Accounts    | Invited registration, hashed passwords, TOTP two-factor authentication with recovery codes, session list and remote sign-out, password change | No verification email, recovery email or SSO                          |
| Reports     | `/reports`, `/reports/{id}`, `/reports/import`, `/reports/export`                                                                             | CRUD, replay-safe import and filtered CSV                             |
| Assets      | `/assets`, `/assets/{id}`, `/assets/health`, `/assets/{id}/health`                                                                            | Create/list/read/edit/retire; health index and fleet ranking          |
| Telemetry   | `/assets/{id}/telemetry`                                                                                                                      | Batch ingestion and filtered listing                                  |
| Maintenance | `/work-orders`, `/work-orders/{id}`                                                                                                           | Versioned work-order lifecycle                                        |
| Planning    | `/planning/calculate`                                                                                                                         | Account-authenticated calculation API; browser planning stays offline |
| Operations  | `/summary`, `/audit`                                                                                                                          | Account counts, request limits and audit metadata                     |
| Probes      | `/api/health`, `/api/ready`                                                                                                                   | Liveness and database readiness                                       |

Normal responses contain `{ "data": ..., "requestId": "..." }`. Errors contain `{ "error": { "code": "...", "message": "..." }, "requestId": "..." }`. Validation may include field errors. CSV is returned as text/csv; successful report deletion has an empty 204 response.

API responses carry a generated X-Request-ID and nosniff. Successful reads carry a strong ETag and `private, no-cache`, so only the caller's own cache keeps them and revalidates them with If-None-Match; file downloads, writes and errors are no-store. No permissive CORS is enabled. The public OpenAPI document is metadata with its own cache policy.

POSIX-shell example (on PowerShell use curl.exe/equivalent quoting, or Invoke-RestMethod):

```sh
curl -c /tmp/factorymind.cookies -H 'Origin: http://localhost:9002' -H 'Content-Type: application/json' -d '{"email":"operator@example.test","password":"YOUR_PASSWORD"}' http://localhost:9002/api/v1/auth/login
curl -b /tmp/factorymind.cookies 'http://localhost:9002/api/v1/assets?limit=50'
```

Cookie files contain authentication material; keep them out of the repository/logs. Treat 401 as requiring sign-in, 409 and 412 as reload/reconciliation, and 429 as backoff using Retry-After. Respect request limits when retrying.

### Caching and conditional requests

Every successful read carries a strong ETag, the SHA-256 of its data, and is marked `private, no-cache` with `Vary: Authorization, Cookie`. Send the tag back in If-None-Match to get an empty 304 while nothing changed; polling integrations then skip unchanged bodies, although each 304 still counts against the request limits. Assets, work orders, meter plans, alert rules, alerts, schedules, production runs, parts, purchase orders, reports, webhooks, crafts, technicians, SLA targets, isolation procedures and criticality assessments also accept `If-Match: W/"v<version>"` on PATCH and DELETE instead of the body `version` (`W/"v0"` for the last three before they are first saved); a stale version answers 412 with the stored `currentVersion` and changes nothing. Writes, errors, file downloads (the account export, report CSV and import templates) and one-time secrets are never cached, and signing out clears the browser cache. See [docs/API.md](docs/API.md#caching-and-conditional-requests) for the rules and curl examples.

```sh
curl -b /tmp/factorymind.cookies -H 'Origin: http://localhost:9002' -H 'Content-Type: application/json' -H 'If-Match: W/"v1"' -X PATCH -d '{"status":"maintenance"}' "http://localhost:9002/api/v1/assets/$ASSET_ID"
```

## Authentication and authorization

- Passwords use asynchronous scrypt, fresh 16-byte salts and 64-byte derived keys. Versioned hashes persist; plaintext passwords do not.
- Session tokens contain 32 random bytes. SQLite stores their SHA-256 digests rather than the cookie value.
- Cookies use HttpOnly, SameSite=Lax and path `/`; HTTPS adds Secure. Expiry is fixed at login rather than sliding.
- A maximum of ten active sessions is retained per account. Logout revokes one; logout-all and password change revoke all.
- Unknown-account and incorrect-password login failures have the same public message. Unknown accounts still perform a derivation.
- Persisted global and email-digest limits throttle login. Forwarded IP headers are not trusted as an identity.
- Mutations require the configured Origin.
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

Resource writes and their audit events share a transaction. Telemetry batches and report imports are atomic: a failing member rolls back earlier inserts. Password derivation runs outside write transactions. Prepared SQL values prevent client input from becoming executable query text.

## Backups, restoration, and retention

### Backup and integrity checks

```sh
npm run db:backup -- ./backups/factorymind-snapshot.sqlite
npm run db:check
```

Backup uses SQLite VACUUM INTO to produce a consistent copy including committed WAL content. Supply a new/empty filename; existing backup data is not silently overwritten. Protect copies like credentials and store them outside the application host according to your retention policy.

`db:check` opens the configured database read-only and runs PRAGMA integrity_check and foreign_key_check; it does not initialize or migrate it. Check a backup by setting FACTORYMIND_DB_PATH to its filename. The command returns integrity and foreignKeys arrays and exits unsuccessfully for corruption or broken references. A clean result does not replace a restore exercise or application-level checks.

### Restore runbook

1. Stop all database writers.
2. Preserve the active database and its WAL/SHM companions for rollback/diagnosis.
3. Select a verified consistent backup and place it at the configured absolute path with service-account ownership.
4. Do not combine a restored main file with unrelated old WAL/SHM files. Move the old database set aside together while stopped.
5. Run db:check against the restored file, then db:migrate for the deployed application version.
6. Start one instance and verify readiness, login, expected asset/report counts and a read-only workflow.
7. Retain rollback copies until restoration has been reviewed.

These are backup/integrity tools, not automatic disaster recovery or encrypted backup hosting.

### Encryption of stored secrets

TOTP seeds and webhook signing secrets must be readable by the server, so they cannot be hashed like passwords. With `FACTORYMIND_ENCRYPTION_KEY` (or `_FILE`) set, they are stored with AES-256-GCM, each bound to its own account or webhook so a value copied elsewhere fails to open.

```sh
# Once, after first setting the key: seal values stored before it existed
npm run db:encrypt-secrets

# Rotation: set the new key, move the old one to FACTORYMIND_ENCRYPTION_PREVIOUS_KEY,
# run the command again to re-key every value, then remove the previous key
npm run db:encrypt-secrets
```

The command changes nothing unless every value opens. At startup the server logs `secrets.unencrypted` or `secrets.unsealed` when plain values remain, and `secrets.key_missing` when values are sealed with a key it does not have: authenticator codes for those accounts are refused with 503 MFA_UNAVAILABLE (recovery codes still work) and webhook deliveries fail until the key is restored. Back the key up separately from the database; a backup without it cannot restore those secrets.

### Audit log verification

```sh
# Recompute every account's audit hash chain (read-only)
npm run db:verify-audit
```

Prints one line per account with `verified`, the number of events checked, the first broken link if any, and the head hash, then a summary; it exits unsuccessfully when any chain is broken. Each prune appends an `audit.pruned` event that names the new anchor, and verification fails with `unattested_anchor` when the anchor does not match it. Keep the head hashes from scheduled runs outside the database, and compare `audit.pruned` events with your prune schedule, to detect a rebuilt chain, removed newest events or a forged prune record. The [audit stream](#audit-stream-for-security-monitoring) and its collector do this continuously from another host.

### Two-factor lockout recovery

```sh
# The person lost their authenticator and every recovery code
npm run db:reset-mfa -- person@example.com
```

This turns two-factor authentication off for that account, deletes its recovery codes and signs out all its sessions; the person signs in with their password and enrols again. It is audited as `mfa.reset_by_operator`. Confirm the person's identity out of band first: whoever can run this command can remove the second factor from any account.

### Retention maintenance

```sh
# Default: remove telemetry/audit older than 90 days,
# plus expired sessions and request windows.
npm run db:prune

# Explicit days, integer 1-3650
npm run db:prune -- 180
```

Pruning permanently removes selected old telemetry/audit rows, old telemetry batch replay markers, resolved alerts and finished webhook deliveries older than the window. Back up first and verify the policy. Reports, accounts, assets and work orders are not pruned. No scheduler is installed; run maintenance through your controlled operations mechanism. Account caps prevent indefinite growth between runs.

## Request limits

Limits are persisted in the database and shared by application processes using the same file:

| Limit                         | Scope                                                                          |
| ----------------------------- | ------------------------------------------------------------------------------ |
| 120 API requests/minute       | Authenticated account traffic                                                  |
| 10 login attempts/15 minutes  | Normalized email digest                                                        |
| 60 login attempts/minute      | Whole backend database                                                         |
| 10 registration attempts/hour | Whole backend database                                                         |
| 5 password changes/15 minutes | Per account, including invalid current-password attempts                       |
| 30 work requests/hour         | Per person or API token, across workspaces                                     |
| 30 applied levellings/hour    | Per person or API token, and 120/hour per workspace; proposals are not counted |
| 30 applied CSV imports/hour   | Per person or API token, refused imports included, and 120/hour per workspace  |
| 120 CSV import dry runs/hour  | Per person or API token                                                        |
| 20 stock analyses/minute      | Per person or API token; applying recommendations is not counted               |
| 20 energy analyses/minute     | Per person or API token; refused requests are not counted                      |
| 30 audit stream pages/minute  | Per API token or signed-in person                                              |
| 20 scorecards/minute          | Per person or API token                                                        |
| 20 asset health reads/minute  | Per person or API token, one asset or the fleet ranking alike                  |
| 20 audit verifications/hour   | Per person or API token, and 80/hour per workspace                             |

A person's budget follows them into every workspace they act in, so members never spend the owner's budgets or each other's. Only applied imports and levellings, whose changes all land in one workspace's records and audit chain, and audit verifications, which each walk that chain whole, also share a workspace ceiling, set at four callers' budgets so no one caller reaches it. Windows are fixed intervals. A 429 response includes Retry-After. Counters survive restarts; operators can prune expired windows with the retention command.

## Validation and concurrency

| Input / resource       | Limit                                                                                     |
| ---------------------- | ----------------------------------------------------------------------------------------- |
| Report title / summary | 120 / 2000 characters                                                                     |
| Server reports         | 5000 per account                                                                          |
| Browser reports        | Newest 200 per browser/origin                                                             |
| Browser import         | 1-200 validated records and bounded JSON body                                             |
| Assets                 | 1000 per account                                                                          |
| CSV import             | 1000 rows and 500,000 characters per file; numbers up to 32 characters; 500 issues listed |
| Work orders            | 5000 per account; descriptions at most 4000 characters                                    |
| Telemetry storage      | 100000 samples per account before pruning                                                 |
| Telemetry batch        | 1-100 samples, each with 1-64 named finite readings                                       |
| Telemetry timestamp    | Past 366 days through five minutes in the future                                          |
| Telemetry values       | Finite numbers from -1e12 to 1e12                                                         |
| Pagination             | Limit 1-100; offset 0-10000                                                               |
| HTTP JSON              | Endpoint-specific streamed byte limits, not just Content-Length                           |

PATCH and DELETE requests of versioned records require the last-read version, in the body or as `If-Match: W/"v<version>"`: a positive integer, or 0 for SLA targets, isolation procedures and criticality assessments not saved yet. Edits increment it. Stale edits/deletes return 409 (412 under If-Match) with the stored `currentVersion` and preserve current data. Reload and reconcile rather than blindly retrying.

Optional report clientId values support replay-safe creation within an account: identical content returns the existing report; changed content under the same ID returns 409. Browser import uses original browser IDs as client IDs, so repeated exact imports do not duplicate reports. Existing server review state is not overwritten by another import.

Work orders follow `open -> in_progress -> completed`. Open/in-progress orders can cancel; completed/cancelled orders can reopen to open. Direct open-to-completed is rejected. Asset status is metadata (`active`, `maintenance`, `offline`, `retired`), never a hardware control command.

## Privacy and data locations

| Data                    | Location                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------- |
| Browser summary         | Browser localStorage until explicitly copied/exported/deleted                       |
| Server summary          | Account-owned SQLite report                                                         |
| Asset/work-order fields | Account-owned database records                                                      |
| Submitted telemetry     | SQLite readings JSON, recorded time and received time                               |
| Password                | Temporary request/derivation memory; salted hash persists                           |
| Session token           | HttpOnly browser cookie; digest in SQLite                                           |
| Invitation              | Server environment/provisioning request, not a stored user credential               |
| Audit                   | Event name, account/resource IDs, timestamp and small count/status/version metadata |

Database files/backups are not encrypted by this application. Use restricted permissions, encrypted volumes, protected backups and TLS. Report summaries may contain sensitive information; review before saving or exporting. CSV neutralizes leading spreadsheet-formula characters and quotes/escapes fields; recipients still need appropriate handling.

Application logs omit bodies, passwords, invitations, raw tokens, raw telemetry and report text. Proxy/infrastructure logging is outside this codebase and must be secured separately.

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
# No environment file is needed for the default local stack.
docker compose up --build --wait
curl --fail http://localhost:9002/api/health
docker compose logs -f factorymind
docker compose ps
```

Compose maps host port 9002 to container port 3000, defaults the browser origin to http://localhost:9002, and mounts named volume `factorymind-data` at /app/data. Adjust origin/network exposure for your TLS deployment. The non-root image creates the data directory with user-node ownership. The default stack needs no env file. For customization, pass --env-file .env.local; the optional secrets overlay uses file-mounted credentials. No secrets are built into the image.

```sh
docker compose down
```

Compose down retains named volumes by default. Do not add volume-removal flags unless intentionally removing persistent account data. The Dockerfile is multi-stage; .dockerignore excludes env files, databases, backups, dependencies, output and Git history. Container health calls database readiness. Validate the container build, persistent volume and health check in the target Docker environment.

## Health checks and observability

| Probe                    | Meaning                             | Response                                                                              |
| ------------------------ | ----------------------------------- | ------------------------------------------------------------------------------------- |
| GET /api/health          | Process liveness; no database call  | 200 status=ok                                                                         |
| GET /api/ready           | Open/migrate DB and execute a query | 200 status=ready and schema version; generic 503 on failure                           |
| GET /api/v1/summary      | Account-owned persisted counts      | Assets, reports, awaiting review, open work orders and samples received in 24 hours   |
| GET /api/v1/audit        | Account action metadata             | Paginated audit records                                                               |
| GET /api/v1/audit/stream | Audit chain for a SIEM              | Events in chain order from a cursor as JSON, NDJSON or CEF, with hashes for the owner |
| GET /api/metrics         | Prometheus scrape (opt-in)          | 404 until FACTORYMIND_METRICS_TOKEN is set; then Bearer-protected text exposition     |

Readiness initializes/migrates the configured database if needed; liveness does not.

Pino structured API logs include generated request ID, method, recognized route template, status and elapsed milliseconds. Correlated failure events record safe error codes. Failure logs include error class rather than private exception text. Capture stdout/stderr and correlate X-Request-ID in your deployment. JSON logs can be forwarded to an operator-managed collector for error tracking. No external tracking account, tamper-proof audit service or alert scheduler is configured automatically.

To scrape metrics, set `FACTORYMIND_METRICS_TOKEN` (32-256 characters, or `FACTORYMIND_METRICS_TOKEN_FILE`) and configure Prometheus with that value as a bearer token for `GET /api/metrics`. The endpoint exposes `factorymind_http_requests_total` and `factorymind_http_request_duration_seconds` by method, route template and status, plus uptime, resident memory and heap use. Labels use route templates, never raw paths, identifiers or queries. Counters are per process and reset on restart.

## Testing and CI

```sh
npm ci
npm run test:all
```

`npm run test:all` runs lint, formatting, typecheck, the unit/integration suite with coverage, the coverage-gate probe, a production build, the standalone artifact check and the production smoke run. It works from a fresh clone with no existing FactoryMind state, external database, account or network access beyond localhost: the smoke runner creates a disposable database and its own random invitation. Browser tests additionally need Chromium (`npx playwright install --with-deps chromium`, then `npm run test:e2e`).

Individual steps remain available:

```sh
npm test
npm run test:backend
npm run typecheck
npm run lint
npm run format:check
npm run build
```

The suite combines React components, deterministic planner/browser-storage cases and **real SQLite integration tests**. Backend tests use isolated in-memory databases or named temporary files. Cases cover passwords, revocation/expiry, account isolation, edit conflicts, Origin/body-size handling, transaction rollback, telemetry timestamps, maintenance transitions, persistent request limits, backup consistency and migration checksums.

Tests use isolated data and do not contact industrial hardware. Fixture emails/passwords are test-only. Do not run experiments against production data. Coverage includes server code, shared logic, dashboard components, API route handlers and the error boundary. Generated UI primitives, illustration metadata and tests are excluded; coverage does not establish industrial model validity. Inspect generated coverage output and assertions when changing boundaries.

GitHub Actions runs install, lint, formatting, typecheck, tests and build on pushes to main and on pull requests (and on demand), so a branch with an open pull request is tested once. A blocking audit checks all dependencies and fails on any reported vulnerability. Dependabot checks npm and Actions dependencies weekly. Passing functional checks does not establish a clean security audit.

## Commands

| Command                   | Purpose                                                 |
| ------------------------- | ------------------------------------------------------- |
| npm ci                    | Reproducible install from lockfile                      |
| npm run dev               | Turbopack development server, port 9002                 |
| npm run build             | Production compilation, lint and type checks            |
| npm start                 | Prepare/start standalone output                         |
| npm test                  | Full suite with selected coverage thresholds            |
| npm run test:all          | Every offline check, build and production smoke run     |
| npm run test:backend      | Backend/readiness integration cases                     |
| npm run typecheck         | Strict TypeScript check                                 |
| npm run lint              | ESLint check                                            |
| npm run format            | Rewrite supported files with Prettier                   |
| npm run format:check      | Check formatting without changes                        |
| npm run db:migrate        | Initialize/apply checksum-verified migrations           |
| npm run db:check          | SQLite integrity check                                  |
| npm run db:backup -- PATH | Consistent copy to a new backup filename                |
| npm run db:prune -- DAYS  | Remove expired sessions/windows and old telemetry/audit |

## Project layout

```text
src/app/                    Next.js routes and layouts
src/app/api/v1/             REST route adapter
src/app/api/health/         Process liveness
src/app/api/ready/          Database readiness
src/app/api/openapi/        Public API specification
src/app/api/metrics/        Opt-in, token-protected Prometheus metrics
src/app/dashboard/line/     Offline production line bottleneck planner
src/app/dashboard/scorecard/ Printable maintenance KPI scorecard
src/components/dashboard/  Planners, reports, account and operational workspace UI
src/components/ui/         UI primitives and split sidebar
src/hooks/                 UI hooks
src/lib/                   Shared planners, robust statistics, browser-report schemas, HTTP client
src/server/                SQL, migrations, auth, limits, services, metrics
src/server/routes/         Declarative /api/v1 route table (methods, access, scopes)
src/server/operations/     Assets, telemetry, work orders, alerts, schedules, reliability
src/test/                  Setup, isolated backend fixtures and shared test helpers
.devcontainer/             Node 22 development container
scripts/                   DB operations, standalone start helper and smoke runner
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
| Readiness 503                 | Check Node version, permissions, persistent volume, free disk and migration checksums                                    |
| SQLITE_BUSY                   | Inspect concurrent writers and disk health; avoid long transactions, write-heavy replicas and unsupported network shares |
| Different dev/production data | Use an absolute DB path or provided npm-start helper; check cwd/env/volume                                               |
| Edit/delete returns 409       | Reload latest resource version and reconcile                                                                             |
| Browser CSV missing rows      | Export follows current filters; server and browser stores are separate                                                   |
| Import conflict               | Same client ID already has different content; preserve copies and resolve deliberately                                   |
| Browser storage unreadable    | Do not overwrite automatically; preserve/export site data before clearing                                                |
| SQLite module missing         | Use Node 22.13+; older runtimes lack the supported built-in interface                                                    |
| Integrity not ok              | Stop writes, preserve the database set, inspect storage and restore a verified backup                                    |
| Standalone styles missing     | Use npm start or prepare static assets as Dockerfile does                                                                |

## Security and operational limits

This is a functioning account backend, not a complete enterprise identity service or industrial control platform. Before any sensitive/public deployment:

- Configure HTTPS, restricted invitations, protected data volumes and tested backups.
- Use one durable SQLite host. High write volume, multiple hosts, shared organizations or advanced recovery need a separate database/deployment design.
- No SSO, verification email, password recovery, administrator console, service-account tokens, organization hierarchy beyond one workspace per owner, email or chat notifications (webhooks are signed HTTP only), distributed queue, socket streaming or industrial connector is implemented.
- Metric names/units are caller-defined. Numeric validation does not establish calibration, provenance or trusted sensor identity.
- Audit rows are hash-chained per account, so edits, insertions and deletions of past events show up in `npm run db:verify-audit`, but they share the database: someone with write access can rebuild a whole chain, drop the newest events or append a forged prune record unless the head hash is kept elsewhere (the audit stream collector keeps it) and prune events are reviewed. They are not a compliance-grade immutable ledger.
- Dependency advisories change over time. Run the blocking audit and review the latest CI result before deployment.
- Host filesystem access can reveal the database/environment; secure the deployment boundary and backup copies.

See [quality and operational limits](docs/quality.md) for test coverage, dependency findings and deployment boundaries.

## Contributing and roadmap

Keep changes focused and include tests for behavior. Add forward migrations rather than rewriting applied history. Exercise ownership/concurrency failure paths for each resource. Keep API documentation and machine-readable contracts aligned with routes and validation.

Future increments include an external identity provider, recovery workflow, explicit organizations/roles, PostgreSQL, durable background jobs (for example running maintenance schedules automatically), alert notifications, spare-parts and labor tracking, and authenticated industrial connectors such as MQTT or OPC UA. Each needs its own design and tests; none is presented as already delivered.

Deployments must be updated separately after source changes unless an automated deployment pipeline is configured.

## Integration credentials and telemetry analytics

The Account panel manages integration API tokens. Creation requires the current password, an explicit permission set, a name and an expiry of 1-90 days (UI default: 7). The full token is returned once, masked by default in the UI and held only in component memory. SQLite stores its SHA-256 digest and a display prefix. Keep the token in your integration secret manager; metadata responses cannot recover it.

An account may have at most 20 active tokens. Revoke individual tokens or every token immediately. Password changes revoke all integration credentials and browser sessions; browser sign-out alone leaves integrations running. Credential management always requires a browser session. Tokens cannot create tokens, change passwords or administer sessions.

Send `Authorization: Bearer <token>` over HTTPS. Omit browser cookies. Machine requests may omit Origin; if Origin is supplied it must match APP_ORIGIN. Sending both authentication mechanisms is rejected. Tokens in query parameters are never accepted. Each token has a 60-request/minute budget, within the existing 120-request/minute account budget. Creation is limited to five attempts per 15 minutes. Metadata includes expiry, revocation and approximate last successful use, updated at most once per minute; the newest 200 entries are listed.

Permissions separately cover asset reads/writes, telemetry reads/writes, report reads/writes, work-order reads/writes (including schedules and reliability), alert reads/writes, planning calculations, account summaries and audit reads. Every operation also enforces account ownership. An optional asset binding permits only asset reads, telemetry reads/writes and, for that asset's health index, alert and work-order reads, all for that one asset. It filters asset listings and denies access to other assets. The UI asset selector shows the newest 100; API callers can bind any owned asset UUID.

### Reliable telemetry delivery

POST `/api/v1/assets/{id}/telemetry` accepts an optional UUID `batchId` alongside `samples`. Persist that UUID with the outgoing batch and reuse it on retries. The server atomically stores the readings and replay marker. Repeating the same batch returns its original accepted count with `replayed: true`, without inserting readings or another audit event. A new batch returns `replayed: false`. Reusing the UUID with changed samples returns 409 IDEMPOTENCY_CONFLICT. Metric key order and equivalent timestamp offsets are normalized; sample order is significant. Without a batch ID each request appends samples.

Replay identity is scoped to account and asset. Markers survive process restarts and remain until explicit database pruning removes them according to the selected retention period (90 days by default). Do not reuse old batch IDs after that retention window. There is a 100,000-marker account cap; monitor and prune deliberately. A matching retry remains safe even after the asset is retired, since it inserts nothing.

### Recorded telemetry summaries

GET `/api/v1/assets/{id}/telemetry/summary?metric=temperature_celsius&bucket=hour` computes summaries from persisted readings. The workspace displays the result as a trend chart and an accessible table. Choose a 24-hour, seven-day or 30-day UI range. API clients can request up to 31 days of hourly buckets or 366 days of daily buckets. Defaults are hourly buckets and the last 24 hours. Explicit ISO date-time bounds include their endpoints and are normalized to UTC.

Results contain count, minimum, maximum and mean per observed UTC bucket and across the whole selected range. The overall mean is weighted by the number of readings. Samples missing the selected metric are excluded. Empty results return count zero and null aggregate values; empty buckets are omitted. Metric names are treated literally, including punctuation. Values retain the caller's units: name metrics consistently. This is descriptive aggregation, not anomaly detection or a prediction.

Schema migration 2 adds `api_tokens` and `telemetry_batches` without changing existing accounts or operational records. Back up before upgrading. Older application versions intentionally refuse newer schema versions; rollback requires the matching database backup.

## Verification and security operations

Run `npm run audit` to check all locked dependencies; the CI job fails on any reported vulnerability. Zod is on the patched major 4 line. The supported framework and React versions are recorded in package.json; upgrades must pass the complete runtime and browser checks, not only installation.

`npm run test:smoke` requires a production build. It creates an isolated database and ephemeral localhost server, exercises authentication, Origin checks, scoped tokens, telemetry replay/aggregation, reports and work orders, then backs up, restores and verifies persistence. It removes only its own temporary directory. Never run destructive tests against a production account.

For browser verification, run `npx playwright install chromium` and `npm run test:e2e` after building. Playwright starts a separate localhost server and database. It tests offline saving, account/workspace actions, mobile overflow and axe WCAG checks. Automated checks do not certify complete accessibility.

CI verifies Node 22 and 24 on Linux and Node 24 on Windows, uploads scoped coverage reports, builds and exercises the production application, builds/tests the Docker image, and publishes a runtime SPDX SBOM artifact. CodeQL runs on changes and weekly. GitHub Actions are pinned to immutable commits and Dependabot proposes updates. Browser failure traces contain disposable fixtures; artifacts have bounded retention.

See [contributing](CONTRIBUTING.md), [security policy](SECURITY.md), [threat model](docs/THREAT-MODEL.md), [operations and recovery](docs/OPERATIONS.md), and [changelog](CHANGELOG.md).

## Release and upgrade verification

The [verification guide](docs/VERIFICATION.md) documents the enforced coverage thresholds, a probe proving that insufficient coverage fails CI, fresh-checkout commands, isolated Compose startup and release identity checks. The [environment guide](docs/ENVIRONMENT.md) documents every application variable and runner-managed setting, file-mounted secret integration, rotation and structured error collection.

Stable semantic tags trigger the release-container workflow. It validates version consistency and main ancestry, verifies the code, builds/smoke-tests the tagged container, and publishes version/commit images to GHCR with a digest artifact. Deployment to a production host remains an explicit operator action; no remote host or cloud account is assumed.
