# Changelog

## Unreleased

### Assets and inventory

- Add CSV imports for assets and spare parts, so a plant can be onboarded from its spreadsheets: POST /imports/assets (assets:write) and POST /imports/parts (inventory:write) take RFC 4180 CSV (quoted cells with commas, quotes and line breaks, a byte-order mark, CRLF or LF line breaks) with a header row in any column order, and default to a dry run that reports each row as create, update, unchanged or invalid, the columns an update changes and every issue by row and column, with a summary and a planHash. Assets are matched by path, the `parent` path such as "Plant / Line 1" followed by the name, ignoring case; a parent may be stored or created by another row, parents are created first, and since the path is the identity an import never moves an asset or forms a cycle. Parts are matched by SKU; `initial_quantity` is posted to the stock ledger as the opening balance of a new part, as POST /parts does, and the stock of stored parts never changes. Blank cells keep stored values, so an import never clears a field and importing a file twice changes nothing; every value passes the API's own schemas. Applying (`dryRun: false`) plans again in one transaction and writes all or nothing: any issue answers 400 IMPORT_INVALID with the issues, and the planHash of a reviewed dry run that no longer matches answers 409 PLAN_CHANGED. Changes are audited with source "import" and each import as `import.applied`. GET /imports/assets/template and /imports/parts/template download the header rows, and the server workspace gains a panel to paste or upload CSV, preview it with the rows that have issues highlighted, download the issues as formula-safe CSV and apply, for planners and above (spare parts also for technicians). Limits: 1,000 rows and 500,000 characters per file, 500 issues listed per report, the account asset, part and stock ledger limits, and 30 applied imports per workspace and hour. No migration.

### Reliability

- Add reliability growth analysis: GET /reliability/growth fits the Crow-AMSAA model N(t) = λt^β by time-terminated maximum likelihood to the failures of one asset, every asset of an equipment type or the whole workspace, optionally for one problem code. Failures and service are traced exactly as in the Weibull analysis, so the two count the same failures, and the service hours of all assets in scope are summed on one operating-time axis (MIL-HDBK-189's equivalent single system), so assets joining the fleet do not read as a trend. It returns β with an exact χ² interval at 80, 90, 95 or 99% confidence and the trend it supports (improving, steady or deteriorating), the unbiased β and λ, Crow's Cramér-von Mises goodness of fit at the matching significance, the instantaneous and cumulative MTBF, the failures expected over 1-366 days of service by the assets in use, a plain-language reading and the cumulative failures (up to 200 points) with the fitted curves. From 10 failures it looks for a change point: the split into two power laws at a failure is reported when twice the log-likelihood it gains exceeds both 16 and 3·ln n (about 1% of single power laws by chance), each segment has 5 failures, and the later segment, which then sets the current rate and the projection, is a power law itself, so a burst such as an outage logged on every asset is not projected forward. At least 3 failures are needed, and a shape outside 0.1-20 is reported as a burst at the start or end of the history rather than a trend. Windows default to ten years, the whole recorded history, and at most 20,000 orders are read. Tests reproduce the MIL-HDBK-189 two-prototype and Crow three-system examples. The server workspace gains a panel with the figures, the segments and a log-log plot. No migration.

## 0.8.0 - 2026-11-01

From recording maintenance to running a maintenance department. Operators report problems into a triaged queue, reliability engineers see whether equipment wears out and what replacement interval is cheapest, planners order and receive spare parts against the reorder list, and owners see their workspace's security weaknesses ranked with the fix for each.

### Maintenance

- Add work requests, the intake step of maintenance: everyone in a workspace, viewers included, reports a problem (title, optional asset, description, location, urgency) with POST /work-requests under the new `requests:write` scope, which every role holds; the reporter comes from the session or token and is shown by display name only. Requests are numbered WR-000001 onwards and read under work-orders:read with status, asset and urgency filters and a triage order. Anyone with work-orders:write accepts one into an open corrective work order in the same transaction, through the checks and limit of POST /work-orders, with urgency mapped to priority (urgent to high) unless overridden, and both records linked; or declines it with a required reason. Decisions are versioned and audited. An open request for the same asset and title (ignoring case and punctuation) within 24 hours answers 409 DUPLICATE_REQUEST, with the existing request's number and ID for callers who may read requests; a reporting-only token is told only that the problem is already reported. Limits: 1,000 open and 10,000 requests per account and 30 reports per hour per person or token. Adds the `work_request.created` webhook event, a "Report a problem" form and triage panel in the server workspace, requests in the account export and open requests in the workspace snapshot. Migration 18 adds work_requests and links work orders to them.

### Reliability

- Add Weibull life analysis: GET /reliability/weibull fits failure lives traced from completed work orders for one asset, or all assets of one equipment type, optionally for one problem code (other modes become suspensions). Preventive replacements and the time since the last renewal are suspensions; repair time is excluded. It returns median-rank regression (Bernard ranks, Johnson's adjustment) and censored maximum likelihood fits, the likelihood fit as headline from 10 failures, MTTF, B10 life, survival at chosen ages, the infant-mortality, random or wear-out pattern with a plain-language reading, a probability plot of up to 200 points and, given planned and failure costs, the age-replacement interval of least cost with its saving. Fewer than 3 distinct failures, or a headline shape outside 0.1-20 (lives without spread, such as one event logged as failures seconds apart, or spanning many orders of magnitude), is reported as insufficient data with no interval, and the reading names the estimator actually used. Intervals are recommended only for the wear-out pattern (β above 1.05) and only when the cheapest age is at least an hour and inside the search range. Windows default to three years (at most ten) and at most 20,000 orders are read. The server workspace gains a panel with an accessible probability plot that can turn an interval of a day or more into a preventive schedule. No migration.

### Inventory

- Add purchase orders and receiving: drafts with up to 200 lines (part, quantity, unit cost defaulting to the average cost) are numbered PO-000001 onwards per account, edited only as drafts with version checks, placed, received and cancelled. POST /purchase-orders/from-reorder drafts one order for every part that needs ordering at its suggested quantity; receipts post each line to the stock ledger through the ordinary receipt path at the ordered cost, dated when posted, refuse over-receipt and complete or partly receive the order in one transaction, and carry the order `version`, so a retried receipt answers 409 VERSION_CONFLICT instead of posting twice; cancelling a partly received order keeps the stock and closes the remainder. Drafts are not on order, so from-reorder leaves out parts already on an open draft and lists them in `skipped` (409 ALREADY_DRAFTED when nothing else needs ordering), and placing refuses with 409 ALREADY_ON_ORDER a part whose need another placed order already covers. Parts report `onOrder` and `reorderNeeded`: a part needs reordering when its stock plus what is on order is at or below its reorder point, and `suggestedOrderQuantity` lifts it above, in the fewest whole reorder quantities or, without one, the gap plus one unit, never more than the 1e9 a line takes; reorder quantities are now 0 or at least 0.001. The 0.7 suggestion (the larger of the reorder quantity and the shortfall) could land a delivery exactly on the reorder point and flag the part again. The summary's new `toReorder` count, the inventory note, from-reorder drafts and `part.reorder_needed` follow the same rule; receipts never announce a need, and a cancelled order that uncovers a part announces it again. Adds the `purchase_order.received` webhook event, audit events for each step, a workspace panel to draft, edit, place, receive and cancel, and purchase orders and lines in the account export. Limits: 200 open and 10,000 orders per account. Lists and the workspace snapshot choose the page of orders before totalling its lines, through an index by order, so a page costs the same however long the history. Migration 17 adds purchase_orders and purchase_order_lines.

### Security

- Add a workspace security posture report: GET /account/security-posture, for owners and admins in a browser session, reviews two-factor coverage of the owner and members, unused, broad and expiring API tokens, webhooks disabled by failures or with old or unreadable signing secrets, secrets stored without encryption, lingering and admin invitations, an owner at the session limit and audit events from before the hash chain. Findings are ranked by severity with the exact fix, scored out of 100 with per-severity caps and graded A to F; the account page shows them with a refresh button. Read-only with bounded queries; it never returns secrets, token values or hashes, admins get counts rather than the owner's token and webhook names, and the owner's two-factor and session checks and two-factor seeds are reported to the owner only, as the audit log keeps those events from admins. No migration.

### Quality

- Make the browser test wait for the saved checklist state instead of the click, removing an intermittent failure when the re-render landed after Playwright's own state check.

## 0.7.0 - 2026-11-01

Reliability engineering and evidence. Maintenance teams can code what failed and why, rank failure modes, service equipment by usage instead of the calendar, prove the audit trail is intact and keep server-readable secrets encrypted on disk.

### Reliability

- Add failure reporting and Pareto analysis: work orders record problem, cause and remedy codes from a catalogue of standard ISO 14224-style codes plus the workspace's own (managed by planners and above), and the production downtime lost. Retired codes stay on, and can be re-saved with, the orders that use them. GET /reliability/pareto ranks failure modes, causes, remedies or bad-actor assets with downtime, cost, cumulative share, the vital few that cause 80% of failures, and how much of the data is coded. Migration 14 adds failure_codes and the work-order failure columns.
- Add usage-based maintenance: plans open a work order when a telemetry counter such as run hours or cycles reaches the next service point (less a lead), evaluated during ingestion. Late readings never move a counter back, a reset counter keeps the remaining distance and starts a new cycle, and missed service points are skipped (counted arithmetically, however many) and audited instead of flooding the backlog. Only a sample's own numeric readings count, so metric names such as `constructor` cannot break ingestion for alert rules or plans. Migration 15 adds meter_plans and links generated work orders.

### Security and evidence

- Make the audit log tamper-evident: every account's events form a SHA-256 hash chain, GET /audit/verify and `npm run db:verify-audit` recompute it and name the first missing, altered or relinked event, and pruning keeps an anchor vouched for by a chained `audit.pruned` event, so retention is not mistaken for deletion and a hand-moved anchor is reported. The API verifies in pages without blocking other requests, 20 times per workspace per hour. Exports carry each event's sequence and hash. Migration 16 adds the chain columns and audit_anchors.
- Encrypt TOTP seeds and webhook signing secrets at rest with AES-256-GCM under an operator key (`FACTORYMIND_ENCRYPTION_KEY` or `_FILE`), each bound to its record. `npm run db:encrypt-secrets` seals existing values and re-keys them during rotation with `FACTORYMIND_ENCRYPTION_PREVIOUS_KEY`; startup logs report unencrypted values or a missing key. Without the key, recovery codes keep working and authenticator codes return 503 MFA_UNAVAILABLE.

### Quality

- Add browser coverage for the 0.7 workflows: a usage-based plan opening work from telemetry, a coded failure report and the Pareto ranking, with an accessibility audit of the resulting workspace.

## 0.6.0 - 2026-11-01

First tagged release since 0.3.0. It also contains the work merged as 0.4 and 0.5, which were not tagged separately.

### Teams and sign-in security

- Add shared workspaces: owners invite other accounts with one-time codes as admin, planner, technician or viewer. Each browser session chooses the workspace it acts in; requests run against the owner's records after a role check that reuses the API scope model, and the audit log names the member who acted. Admins manage members below admin, owners can require two-factor authentication for members, removed members are refused on their next request, and OpenAPI lists the roles allowed for every operation. Migration 13 adds workspace_members, workspace_invitations, the session workspace, audit actor and team settings.
- Add TOTP two-factor authentication: authenticator enrolment with a confirmed code, ten hashed single-use recovery codes, replay protection per 30-second step, second-factor prompts at sign-in and password change, and other sessions signed out on enrolment. Add a session list with last activity and user agent, and remote sign-out of any session. Migration 12 adds the user MFA columns, recovery_codes and session ids, user agents and activity times.

### Platform

- Remove 20 unused generated UI components and the 18 runtime packages only they needed: runtime dependencies drop from 38 to 20.
- Upgrade lucide-react to 1.x, dotenv to 18 (loaded quietly so it cannot corrupt CLI output or JSON logs), jsdom to 30 and @testing-library/jest-dom to 7, and move CI actions to checkout 7, setup-node 7, setup-python 7, upload-artifact 7 and the current CodeQL v4, still pinned to commit SHAs.
- Remove hosted-IDE workspace files and a managed-hosting configuration that did not match the supported deployments.
- Add `npm run db:reset-mfa -- EMAIL` for operator recovery when someone loses both their authenticator and recovery codes.
- Add architecture decision records in docs/adr for storage, routing and authorization, webhooks, shared workspaces and two-factor authentication.

### Maintenance operations (merged as 0.5)

- Add signed webhooks: account owners subscribe HTTPS endpoints to alert, work-order completion and reorder-point events. Deliveries are queued in the same transaction as the change, signed with HMAC-SHA256, retried with backoff for about nine hours, logged with redelivery, and disabled after five consecutive failures. Targets must be public HTTPS addresses, re-checked at every attempt and pinned to the vetted IP. Migration 11 adds webhooks and webhook_deliveries; `db:prune` removes old finished deliveries. Account exports list webhook settings without signing secrets.
- Add an asset hierarchy: assets take an optional `parentId` (up to six levels, cycles rejected with 409 ASSET_CYCLE), `/assets/{id}/hierarchy` returns ancestors, descendants and status totals, `/assets?parentId=` lists children, and `/work-orders?assetId=&includeDescendants=true` covers a whole subtree. The registry shows assets as a tree with a parent picker. Migration 10 adds assets.parent_id.
- Add work-order checklists: ordered steps with required flags, completion times and notes; completing an order with required steps open returns 409 CHECKLIST_INCOMPLETE; work orders report checklist progress; schedules carry checklist templates copied into every generated order. Migration 9 adds work_order_checklist and maintenance_schedules.checklist_json.
- Account exports now include labor entries and checklist items, so maintenance cost and sign-off history leave with the account.
- Load the server workspace with one GET /account/workspace request instead of nine. Each change refreshed every list separately, so about a dozen actions in a minute exhausted the 120-request account budget and the page stopped updating until the minute ended.
- Book parts and labor against work orders: issue parts at the average cost, return unused parts at the cost they were issued at, log technician hours and rates, and see each order's parts, labor and total cost. GET /maintenance-costs reports cost by asset and maintenance type. Work orders gain a cost panel and the workspace a maintenance cost report. Migration 8 adds labor_entries.
- Add a spare parts inventory: parts with unique SKUs, a stock ledger of receipts and count adjustments with running balances, moving average costing, reorder points with suggested order quantities, inventory:read/inventory:write scopes, summary figures, a workspace panel and export of parts and movements. Migration 7 adds parts and part_transactions.

### Condition monitoring, planning and OEE (merged as 0.4)

- Account export reads every table in one transaction for a consistent snapshot, and refuses requests that browsers mark as coming from another site before spending the five-per-hour export budget.
- Line planner: when a zero-yield station starves every upstream station of good output, the zero-yield station is now named as the bottleneck. Stations that share a name, and anomaly rows with equal timestamps and values, no longer collide as React keys.
- Reliability no longer counts cancelled corrective orders as failures and computes repair times from the same asset-linked orders as the failure count. The work-order form now defaults to Unclassified, so only orders deliberately marked corrective affect MTBF and availability.
- Resolve a rule's active alert when its metric, operator or threshold changes, instead of merging later readings into an alert that describes the old condition. Rule deletion and condition changes record the reason on the alert.resolved audit event.
- Fix alert recovery tracking: a late breach recorded before a newer recovery no longer clears `clearedAt`, the earliest recovery after the latest breach is kept, and an acknowledged alert that recovers and then breaches again returns to open. Alert evaluation prepares its statements once per ingestion instead of once per rule and sample.
- Add production runs and measured OEE: validated run records (times, planned time, downtime with reasons, ideal cycle time, total and good counts) with per-run availability, performance, quality and OEE; GET /oee combining runs overall, per asset and per day with a time-loss breakdown and a downtime Pareto; production:read/production:write scopes; workspace recording and analysis panels; runs included in the account export. Migration 6 adds production_runs.
- Update dependencies within their declared ranges (Radix UI primitives, tailwind-merge, TypeScript 5.9 and others) and resolve the moderate minimatch denial-of-service advisory (GHSA-g3hv-75wg-m249) in the ESLint toolchain by overriding minimatch to 11.0.x, which has no patched 3.x or 10.x release. A test fails if the lint configuration enables a plugin rule that still calls the minimatch 3 function export, which crashes on 11.x. The blocking dependency audit reports no known vulnerabilities again. Dependabot groups minor and patch updates.
- Add `npm run test:all` for every offline check, build and production smoke run from a fresh clone, and a Node.js 22 development container that installs dependencies and migrates a local database.
- Add opt-in Prometheus metrics at GET /api/metrics (hidden until FACTORYMIND_METRICS_TOKEN or its _FILE variant is set, then Bearer-protected): request counts and duration histograms by method, route template and status, plus uptime and memory. Add GET /account/export, a session-only JSON download of every owned record with bounded telemetry and audit history, linked from the account page.
- Add a serial production line bottleneck planner: station capacity after availability and downstream scrap, bottleneck and next constraint, utilization, line balance efficiency, takt time, demand gap and the bottleneck machine count needed for demand. It runs offline at /dashboard/line, can be saved as a planning report, and is available as POST /planning/line for planning:calculate integrations.
- Add preventive maintenance schedules: recurring plans with interval, lead time, type and priority, and an idempotent POST /maintenance-schedules/run that opens due work orders, skips missed occurrences instead of flooding the backlog and links orders through scheduleId. Migration 5 adds maintenance_schedules and work_orders.schedule_id. The workspace adds a schedules panel; workspace actions can report results returned by the server.
- Record work-order maintenance type (corrective, preventive, inspection) and lifecycle start/completion times, and add GET /reliability with MTTR, median repair time, MTBF, estimated availability, preventive on-time compliance, planned-work share, response time, backlog age and a per-asset failure ranking. Migration 4 adds the work-order columns; existing orders stay unclassified without recorded times. The workspace adds a reliability panel and a maintenance-type field.
- Add GET /assets/{id}/telemetry/anomalies: robust (median/MAD modified z-score) outlier screening over up to 5000 recent readings, a least-squares drift trend with R², and an optional projection of when the fitted line reaches a chosen level. The telemetry workspace gains an analysis panel with selectable window and sensitivity.
- Add condition monitoring: per-asset threshold alert rules (gt/gte/lt/lte, warning/critical) evaluated inside the telemetry ingestion transaction, one deduplicated active alert per rule with occurrence, peak and recovery tracking, an acknowledge/resolve lifecycle, optional linked work orders and new alerts:read/alerts:write token scopes. Migration 3 adds the alert_rules and alerts tables; db:prune also removes resolved alerts older than the retention window and reports them as resolvedAlerts.
- Route every /api/v1 operation through one declarative table. Token scopes, method checks and log path templates now derive from it, and tests keep it in step with docs/openapi.json and the API reference. Integration-token behavior changes: a scoped token using an unsupported method on a known route now receives 405 with Allow instead of 403 (asset-bound tokens still receive 404 for other assets first); an invalid ID combined with an unsupported method now reports 405 before 400; and existing scopes cover the new endpoints in their area (work-orders:read/write also reach reliability and maintenance schedules, planning:calculate also reaches /planning/line).

## 0.3.0 - 2026-10-30

- Allow optional work-order deadlines from the browser and display persisted due times.
- Add account-wide maintenance attention cards for overdue, critical, upcoming and unscheduled work.
- Add asset status counts and telemetry freshness based on recorded sample time, excluding retired assets and future samples.
- Support combined work-order priority, asset and exclusive deadline filters with deterministic due-date ordering and matching pagination totals.
- Document API response contracts, time boundaries, account isolation and operational limitations.
- Verify published container digests by pulling from the registry, and automatically attach checksummed maintenance tools to tagged releases.

## 0.2.0 - 2026-10-29

### Runtime, isolation and release improvements

- Fix PATCH validation so creation defaults cannot silently erase unchanged metadata, lower work-order priority or reactivate a retired asset; reject version-only updates.

- Upgrade Next.js to 16.4 and React to 19.3 with compatible calendar, chart and form packages. Retain ESLint 9 because current lint-plugin peer ranges do not accept ESLint 10.
- Replace ad hoc request logs with Pino request/failure events, correlation IDs, route templates and secret redaction.
- Support bounded, file-mounted registration invitations with explicit source-conflict and rotation tests.
- Bundle the database maintenance CLI into the runtime image so Docker-only hosts can check, back up and prune data without development tooling.
- Make Docker Compose startup work without an env file, add an explicit mounted-secret overlay, and exercise both plus persistent data in CI.
- Use the conventional Vitest configuration entry point and prove that insufficient coverage fails the build with a dedicated gate probe.
- Separate asset, telemetry, work-order and summary services while preserving account ownership, transactions and existing import compatibility.
- Use external-store subscriptions for browser reports, viewport state and carousel state; protect initial network responses after unmount.
- Add private-repository-compatible local security rules and full-history secret scanning, with explicit CodeQL entitlement handling and protected package visibility.
- Add stable semantic release validation and a tested GHCR container publishing workflow.
- Document application, deployment and runner-owned environment settings, error collection and reproducible verification.

### Security and reliability

- Use patched validation and framework CSS dependencies; dependency audit reports no known vulnerabilities at verification time.
- Add clickjacking, MIME, referrer, base URI, object embedding and browser permission headers. Remove external font requests and use a system font stack.
- Prevent stale telemetry requests from displaying one asset's readings under another selected asset.
- Add a safe page error boundary with retry navigation.
- Exclude operator secrets, databases, source and test artifacts from standalone packaging, and verify the release artifact before runtime checks.
- Detect orphaned references as well as SQLite corruption in the read-only integrity CLI.
- Correct text contrast on planning, account, reporting and workspace pages.

### Verification and operations

- Expand component and API-client tests and product-code coverage reporting.
- Exercise production startup, credential isolation, scoped API access, telemetry replay and backup/restore with a disposable smoke runner.
- Add Chromium workflow and automated accessibility checks.
- Make dependency audit blocking, pin GitHub Actions, test Node 22/24 and Windows, build/test Docker in CI, upload coverage and a runtime SBOM, and add scheduled CodeQL analysis.
- Document contribution, threat boundaries, deployment signals, incident response and restore procedures.

## 0.1.0

Initial application and subsequent operational workspace foundation: offline capacity planning, browser reports, private SQLite accounts, server reports, assets, telemetry, versioned work orders, scoped integration tokens, replay-safe batches and recorded telemetry summaries. Existing history remains authoritative for individual change dates.
