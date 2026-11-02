# FactoryMind HTTP API

This reference describes the implemented Node/SQLite backend. See [OpenAPI](openapi.json) for machine-readable operations and schemas, and the [README](../README.md) for provisioning/deployment, retention, privacy and limitations.

## Transport and authentication

Base path: `/api/v1`. Private resources accept the `factorymind_session` cookie issued by login or a scoped Bearer integration token. Account and credential management require the session cookie. Browser same-origin requests send cookies automatically; CLI clients need a cookie jar. Do not log, share or commit it.

Every cookie-authenticated mutation requires `Origin` equal to APP_ORIGIN. Bearer requests may omit Origin; any supplied Origin must match APP_ORIGIN. Missing/wrong Origin returns 403 before mutation. JSON writes require application/json. Duplicate query keys are rejected. There is no open CORS policy.

All API responses carry nosniff and X-Request-ID. Successful GET responses carry a strong ETag with `Cache-Control: private, no-cache` and `Vary: Authorization, Cookie`, and answer a matching If-None-Match with an empty 304; file downloads and every other response carry no-store. Versioned records also accept `If-Match: W/"v<version>"` on PATCH and DELETE; see [Caching and conditional requests](#caching-and-conditional-requests). JSON success is `{data, requestId}`; errors are `{error:{code,message,fields?,existingId?,currentVersion?,issues?},requestId}`; a 409 VERSION_CONFLICT on a record or a 412 PRECONDITION_FAILED carries the record's stored `currentVersion` (applying a levelling plan or a stock optimisation names what changed in the message instead). CSV is raw text with attachment metadata, and audit stream pages in NDJSON or CEF are raw lines with their cursor in headers. Report deletion returns empty 204. Unsupported methods return 405 with Allow.

## Endpoint matrix

All paths below have the `/api/v1` prefix. Auth names the scope an integration token needs, and a browser session may call the same operation within its workspace role; a row of several methods names each one's scope in turn, once for consecutive methods that share it. Session marks operations only a browser session can call; `x-workspace-access` in OpenAPI says which workspace roles may (see [Shared workspaces and roles](#shared-workspaces-and-roles)).

| Method           | Path                                                     | Auth                                 | Body/query                                                                                                            |
| ---------------- | -------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| POST             | /auth/register                                           | Invitation                           | email, name, password, registrationToken                                                                              |
| POST             | /auth/login                                              | Public                               | email, password, code with two-factor on                                                                              |
| GET              | /auth/me                                                 | Optional session                     | Returns nullable user, registrationEnabled                                                                            |
| POST             | /auth/logout                                             | Session                              | No body required                                                                                                      |
| POST             | /auth/logout-all                                         | Session                              | No body required                                                                                                      |
| POST             | /auth/password                                           | Session                              | currentPassword, newPassword, code with two-factor on                                                                 |
| GET              | /auth/mfa                                                | Session                              | Two-factor status                                                                                                     |
| POST             | /auth/mfa/setup                                          | Session                              | password                                                                                                              |
| POST             | /auth/mfa/enable                                         | Session                              | code (6 digits)                                                                                                       |
| POST             | /auth/mfa/disable                                        | Session                              | password, code                                                                                                        |
| POST             | /auth/mfa/recovery-codes                                 | Session                              | password, code                                                                                                        |
| GET              | /auth/sessions                                           | Session                              | Own unexpired sessions                                                                                                |
| DELETE           | /auth/sessions/{id}                                      | Session                              | Session UUID                                                                                                          |
| GET/POST/DELETE  | /auth/tokens                                             | Session                              | Own token metadata / name, password, expiresInDays, scopes, assetId / revokes all ([tokens](#integration-api-tokens)) |
| DELETE           | /auth/tokens/{id}                                        | Session                              | Token UUID                                                                                                            |
| GET              | /account/export                                          | Session                              | JSON download of all owned records                                                                                    |
| GET              | /account/workspace                                       | Session                              | Workspace snapshot in one request                                                                                     |
| GET              | /account/memberships                                     | Session                              | Workspaces you can act in                                                                                             |
| POST             | /account/memberships/accept                              | Session                              | code                                                                                                                  |
| POST             | /account/memberships/active                              | Session                              | workspaceId                                                                                                           |
| DELETE           | /account/memberships/{workspaceId}                       | Session                              | Leave a workspace                                                                                                     |
| GET/PATCH        | /account/team                                            | Session (admin / owner)              | requireMfa                                                                                                            |
| POST             | /account/team/invitations                                | Session (admin)                      | role, expiresInDays (1-14)                                                                                            |
| DELETE           | /account/team/invitations/{id}                           | Session (admin)                      | Invitation UUID                                                                                                       |
| PATCH/DELETE     | /account/team/members/{userId}                           | Session (admin)                      | role / member UUID                                                                                                    |
| GET              | /account/security-posture                                | Session (admin)                      | Ranked security findings, score and grade                                                                             |
| GET/POST         | /account/webhooks                                        | Session                              | name, url, events, password                                                                                           |
| GET/PATCH/DELETE | /account/webhooks/{id}                                   | Session                              | version and name/url/events/enabled; password to change url                                                           |
| POST             | /account/webhooks/{id}/rotate-secret                     | Session                              | password, version                                                                                                     |
| POST             | /account/webhooks/{id}/test                              | Session                              | No body; delivers a webhook.test event now                                                                            |
| GET              | /account/webhooks/{id}/deliveries                        | Session                              | limit (1-100), status                                                                                                 |
| POST             | /account/webhooks/{id}/deliveries/{deliveryId}/redeliver | Session                              | No body                                                                                                               |
| GET              | /reports                                                 | reports:read                         | limit, offset, kind, status, search, since, until                                                                     |
| POST             | /reports                                                 | reports:write                        | kind, title, summary, metrics, optional clientId                                                                      |
| GET              | /reports/{id}                                            | reports:read                         | UUID                                                                                                                  |
| PATCH            | /reports/{id}                                            | reports:write                        | version and title/summary/status changes                                                                              |
| DELETE           | /reports/{id}                                            | reports:write                        | version                                                                                                               |
| POST             | /reports/import                                          | reports:write                        | records: 1-200 browser-format records                                                                                 |
| GET              | /reports/export                                          | reports:read                         | Report filters; pagination ignored for export                                                                         |
| GET              | /reports/scorecard                                       | work-orders:read                     | period (month, quarter), at; tokens also need inventory:read, production:read                                         |
| GET/POST         | /assets                                                  | assets:read / assets:write           | Pagination, parentId, riskClass / asset fields, parentId                                                              |
| GET/PATCH        | /assets/{id}                                             | assets:read / assets:write           | UUID / version and changed metadata                                                                                   |
| GET              | /assets/{id}/hierarchy                                   | assets:read                          | UUID; not for asset-bound tokens                                                                                      |
| GET              | /assets/health                                           | assets:read                          | limit, offset, equipmentType, parentId (subtree); tokens also need alerts:read, telemetry:read, work-orders:read      |
| GET              | /assets/{id}/health                                      | assets:read                          | UUID; tokens also need alerts:read, telemetry:read, work-orders:read                                                  |
| GET/POST         | /assets/{id}/telemetry                                   | telemetry:read / telemetry:write     | Pagination/date-time filters / samples batch                                                                          |
| GET              | /assets/{id}/telemetry/summary                           | telemetry:read                       | metric, bucket, since, until                                                                                          |
| GET              | /assets/{id}/telemetry/anomalies                         | telemetry:read                       | metric, since, until, cutoff, projectTo                                                                               |
| GET/POST         | /work-orders                                             | work-orders:read / work-orders:write | Pagination, status, assigneeId, craft, week / order fields                                                            |
| GET/PATCH        | /work-orders/{id}                                        | work-orders:read / work-orders:write | UUID / version and changed fields/status; cancelling under a permit in force also needs assets:write                  |
| GET/POST         | /work-requests                                           | work-orders:read / requests:write    | status, assetId, urgency, sort / asset, title, urgency                                                                |
| GET              | /work-requests/{id}                                      | work-orders:read                     | UUID                                                                                                                  |
| POST             | /work-requests/{id}/accept                               | work-orders:write                    | version, optional work-order overrides, note                                                                          |
| POST             | /work-requests/{id}/decline                              | work-orders:write                    | version, reason                                                                                                       |
| POST             | /work-orders/{id}/parts                                  | inventory:write                      | partId, quantity, kind issue/return, note                                                                             |
| POST             | /work-orders/{id}/labor                                  | work-orders:write                    | technician, hours, hourlyRate, performedAt, note                                                                      |
| DELETE           | /work-orders/{id}/labor/{entryId}                        | work-orders:write                    | UUIDs                                                                                                                 |
| GET              | /work-orders/{id}/costs                                  | work-orders:read                     | UUID                                                                                                                  |
| GET/POST         | /work-orders/{id}/checklist                              | work-orders:read / work-orders:write | UUID / description, required                                                                                          |
| PATCH/DELETE     | /work-orders/{id}/checklist/{itemId}                     | work-orders:write                    | done, note / UUIDs                                                                                                    |
| GET              | /maintenance-costs                                       | work-orders:read                     | since, until, assetId                                                                                                 |
| GET              | /reliability                                             | work-orders:read                     | since, until, assetId                                                                                                 |
| GET              | /reliability/pareto                                      | work-orders:read                     | by, since, until, assetId, riskClass                                                                                  |
| GET              | /reliability/weibull                                     | work-orders:read                     | assetId or equipmentType, problemCode, since, until, costs                                                            |
| GET              | /reliability/growth                                      | work-orders:read                     | scope, problemCode, since, until, confidence, horizonDays                                                             |
| GET/POST         | /meter-plans                                             | work-orders:read / work-orders:write | Pagination, assetId, active / plan fields                                                                             |
| GET/PATCH        | /meter-plans/{id}                                        | work-orders:read / work-orders:write | UUID / version and changed fields                                                                                     |
| GET/POST         | /failure-codes                                           | work-orders:read / assets:write      | — / kind, code, label                                                                                                 |
| PATCH            | /failure-codes/{id}                                      | assets:write                         | label, active                                                                                                         |
| GET/POST         | /crafts                                                  | work-orders:read / assets:write      | — / name                                                                                                              |
| PATCH            | /crafts/{id}                                             | assets:write                         | version, name, active                                                                                                 |
| GET/POST         | /technicians                                             | work-orders:read / assets:write      | Pagination, active, craft / memberId or name, crafts, hours                                                           |
| GET/PATCH        | /technicians/{id}                                        | work-orders:read / assets:write      | UUID / version, name, crafts, weeklyHours, active                                                                     |
| GET              | /my-work                                                 | work-orders:read                     | limit, offset; the caller's open assigned work                                                                        |
| GET              | /planning/capacity                                       | work-orders:read                     | weeks (1-12); load by week, craft and technician                                                                      |
| POST             | /planning/schedule/level                                 | work-orders:write                    | weeks, apply, planId; proposes or writes scheduled weeks                                                              |
| GET              | /sla/targets                                             | work-orders:read                     | Response and resolution targets by priority                                                                           |
| PATCH            | /sla/targets/{priority}                                  | assets:write                         | version, responseHours, resolutionHours                                                                               |
| GET              | /reports/sla                                             | work-orders:read                     | since, until, assetId; compliance by priority, asset, month                                                           |
| GET/PATCH        | /assets/{id}/isolation-procedure                         | assets:read / assets:write           | UUID / version, points (replaces all)                                                                                 |
| GET/POST         | /permits                                                 | work-orders:read / assets:write      | status, assetId, workOrderId / workOrderId, note                                                                      |
| GET              | /permits/{id}                                            | work-orders:read                     | UUID                                                                                                                  |
| POST             | /permits/{id}/steps                                      | work-orders:write                    | position, step, by, version                                                                                           |
| POST             | /permits/{id}/close                                      | assets:write                         | version                                                                                                               |
| PATCH            | /assets/{id}/criticality                                 | assets:write                         | version, five scores of 1-5, note                                                                                     |
| GET              | /reports/criticality                                     | assets:read                          | Risk matrix and assets by criticality class                                                                           |
| GET/POST         | /maintenance-schedules                                   | work-orders:read / work-orders:write | limit, offset, assetId, active / schedule fields                                                                      |
| POST             | /maintenance-schedules/run                               | work-orders:write                    | No body; opens due work orders                                                                                        |
| GET/PATCH/DELETE | /maintenance-schedules/{id}                              | work-orders:read / work-orders:write | UUID / version and changed fields / version                                                                           |
| GET/POST         | /production-runs                                         | production:read / production:write   | limit, offset, assetId, since, until / run fields                                                                     |
| GET/PATCH/DELETE | /production-runs/{id}                                    | production:read / production:write   | UUID / version and changed fields / version                                                                           |
| GET              | /oee                                                     | production:read                      | since, until, assetId                                                                                                 |
| GET              | /energy/performance                                      | telemetry:read                       | assetIds, metric, measure, periods, confidence; tokens also need production:read                                      |
| GET/POST         | /parts                                                   | inventory:read / inventory:write     | limit, offset, search, lowStock, active / part fields                                                                 |
| GET/PATCH        | /parts/{id}                                              | inventory:read / inventory:write     | UUID / version and changed fields                                                                                     |
| GET/POST         | /parts/{id}/transactions                                 | inventory:read / inventory:write     | limit, offset / receive or adjust movement                                                                            |
| GET/POST         | /purchase-orders                                         | inventory:read / inventory:write     | limit, offset, status, search, partId / supplier, lines                                                               |
| POST             | /purchase-orders/from-reorder                            | inventory:write                      | supplier, optional partIds                                                                                            |
| GET/PATCH        | /purchase-orders/{id}                                    | inventory:read / inventory:write     | UUID / version, draft fields or status                                                                                |
| POST             | /purchase-orders/{id}/receipts                           | inventory:write                      | lines (lineId, quantity), note, version                                                                               |
| GET              | /inventory/optimisation                                  | inventory:read                       | period, periods, until, lead time, service level, costs                                                               |
| POST             | /inventory/optimisation/apply                            | inventory:write                      | parameters from the report, settings, parts with versions                                                             |
| POST             | /imports/assets                                          | assets:write                         | csv, dryRun, planHash; asset rows matched by path                                                                     |
| GET              | /imports/assets/template                                 | assets:write                         | CSV header row of an asset import                                                                                     |
| POST             | /imports/parts                                           | inventory:write                      | csv, dryRun, planHash; part rows matched by SKU                                                                       |
| GET              | /imports/parts/template                                  | inventory:write                      | CSV header row of a part import                                                                                       |
| POST             | /planning/calculate                                      | planning:calculate                   | Full capacity plan input                                                                                              |
| POST             | /planning/line                                           | planning:calculate                   | hours, stations, optional demand                                                                                      |
| GET              | /summary                                                 | summary:read                         | Account totals                                                                                                        |
| GET              | /audit                                                   | audit:read                           | limit, offset                                                                                                         |
| GET              | /audit/verify                                            | audit:read                           | Recomputes the audit hash chain                                                                                       |
| GET              | /audit/stream                                            | audit:read                           | after, limit, format (json, ndjson or cef)                                                                            |
| GET/POST         | /alert-rules                                             | alerts:read / alerts:write           | limit, offset, assetId / rule fields                                                                                  |
| GET/PATCH/DELETE | /alert-rules/{id}                                        | alerts:read / alerts:write           | UUID / version and changed fields / version                                                                           |
| GET              | /alerts                                                  | alerts:read                          | limit, offset, status, severity, assetId                                                                              |
| GET/PATCH        | /alerts/{id}                                             | alerts:read / alerts:write           | UUID / status and version                                                                                             |

Public routes outside v1: GET /api/health (liveness), GET /api/ready (database readiness), GET /api/openapi (specification). GET /api/metrics serves Prometheus metrics only to a scraper presenting the operator's FACTORYMIND_METRICS_TOKEN and answers 404 when none is configured. Readiness can initialize/apply migrations; liveness and OpenAPI do not open the database.

## Accounts

Register with an operator-provisioned invitation:

```json
{
  "email": "operator@example.test",
  "name": "Operator",
  "password": "REPLACE_WITH_A_UNIQUE_PASSWORD",
  "registrationToken": "OPERATOR_PROVIDED_INVITATION"
}
```

Registration returns 201 with `data.user`, but does not set a session. Email is trimmed/lowercased and must be valid, max 254 characters. Name is 1-100 trimmed characters. Registration/change passwords are 12-128 characters. Invitation must match configured secret; no configured secret closes signup.

Login accepts email/password and returns `data.user` plus HttpOnly SameSite=Lax cookie, Secure on HTTPS. GET /auth/me returns `{user:null,registrationEnabled:boolean}` when signed out. User objects contain id, email, name and createdAt, never a password hash/token.

Logout revokes one session; logout-all revokes every session for the account. Password replacement verifies the old password, stores a new salted hash, revokes every session and clears the current cookie. The client must log in again. Unknown login accounts and wrong passwords use the same error. There is no recovery or verification-email endpoint.

## Reports

Create a private summary:

```json
{
  "kind": "planning",
  "title": "Shift 2 energy scenario",
  "summary": "Assumptions and estimated result, reviewed by operator.",
  "metrics": { "goodUnits": 803, "energy": 88.8, "dailyCost": 13.32 },
  "clientId": "1e3b4c5d-1111-4222-8333-123456789abc"
}
```

Kinds: fault, optimization, ergonomics, planning. Title: 1-120 trimmed characters. Summary: at most 2000. Metrics permit only throughput, energy, ergonomics, confidence, goodUnits and dailyCost. Values are finite/nonnegative, at most 1e12; confidence/ergonomics are 0-100. Currency/assumptions belong in summary; metric fields alone do not encode units beyond this convention.

Creation sets server UUID, new status, version 1 and timestamps. Optional clientId is unique within the account. Exact replay returns existing report with 200; new insertion returns 201. Reusing it with different content returns 409 rather than overwriting.

List query defaults: limit=50, offset=0. Maximum limit=100, offset=10000. Return data: `{items,total,limit,offset,nextOffset}`. Ordering is createdAt descending then ID descending. Kinds/statuses are exact; search is a literal case-insensitive title/summary substring; since/until are inclusive YYYY-MM-DD UTC dates. Invalid dates/reversed ranges return 400. Concurrent inserts can shift offset-based pages; this is not snapshot pagination.

Edit requires current version:

```json
{ "version": 1, "status": "reviewed", "title": "Reviewed scenario" }
```

Only title, summary and status can change. At least one changed field is required. Status is new/reviewed. Successful edits increment version and updatedAt. DELETE accepts `{version:2}` and returns 204. Stale versions return 409; foreign/missing IDs return 404. Deletion retains an audit event, not report text.

Import accepts `{records:[...]}` in the existing browser record format: id, createdAt, kind, title, summary, metrics, status. Original IDs become client IDs; createdAt is preserved/normalized and may not be over five minutes in the future. The batch is transactional. Exact duplicate content is skipped, conflicting reused IDs roll back the whole batch. Response: `{imported,skipped}`. Browser originals remain unchanged. Review state of an existing server match is not overwritten.

Export applies the same type/status/search/date filters, ignores pagination and emits all matching rows within the 5000-report account cap. Fields are quoted/escaped and spreadsheet-formula prefixes neutralized. It returns a UTF-8 CSV attachment. Exporting does not remove data.

## Asset registry

```json
{
  "name": "Motor A",
  "equipmentType": "Induction motor",
  "location": "Line 1",
  "status": "active"
}
```

Name: 1-120 characters; equipmentType: 1-100; location: up to 150, default empty. Status defaults active and can be active/maintenance/offline/retired. Records have id, createdAt, updatedAt and version. GET list returns items/total/limit/offset.

PATCH requires version plus changed fields. There is no delete endpoint: retire assets to preserve associated history. Retired assets remain readable/editable but cannot receive new telemetry. Asset status is metadata and never a hardware command. Account limit: 1000.

## Telemetry

```json
{
  "samples": [
    {
      "recordedAt": "2026-10-28T08:00:00.000Z",
      "readings": { "temperature_celsius": 75, "vibration_hz": 0.02 }
    }
  ]
}
```

Batches contain 1-100 samples. Each sample has 1-64 nonempty named metrics; names max 64 characters and numeric values finite from -1e12 to 1e12. Units are caller-defined. Time must be valid offset-aware ISO, no older than 366 days and at most five minutes ahead of server time. Stored times normalize to UTC. The server assigns sample ID and receivedAt.

POST returns 201 `{accepted:N}`. Any invalid sample rolls back the batch. Asset ownership is checked before ingest. Storage cap is 100000 samples/account until operator pruning. Duplicate readings/timestamps are allowed: this endpoint is not deduplicating sensor delivery.

GET accepts limit/offset and optional ISO since/until inclusive recorded-time filters. Return items include id, assetId, recordedAt, receivedAt and readings. Ordering is recordedAt descending then ID descending. This is HTTP storage, not an authenticated hardware-provenance or streaming protocol.

## Maintenance work orders

```json
{
  "assetId": null,
  "title": "Inspect bearings",
  "description": "Investigate recent vibration readings.",
  "priority": "high",
  "dueAt": "2026-10-29T12:00:00.000Z"
}
```

Asset is optional/null but must be owned when provided. Title: 1-160 characters; description max 4000, default empty. Priority: low/medium/high/critical; without one, the asset's criticality class sets it (A high, B medium, C low), and it is medium for an asset never assessed or no asset at all, so the order's service-level targets follow. dueAt is null or ISO timestamp. Creation starts open/version 1. Cap: 5000/account.

PATCH accepts version and changed metadata/status. Allowed state transitions:

```text
open -> in_progress or cancelled
in_progress -> completed or cancelled
completed -> open
cancelled -> open
```

Keeping the same status while editing metadata is allowed. Direct open-to-completed is rejected. Fields can remove an asset/dueAt using null. GET list accepts limit/offset and optional exact status. No delete or notification endpoint is implemented.

## Work requests

Work requests are how people who may not create work orders report a problem; someone who may write work orders then accepts it into a work order or declines it. POST `/work-requests` (requests:write, held by every workspace role including viewer) takes `title` (1-160), optional `assetId` (an asset of the workspace), `description` (up to 2000), `location` (up to 150, where the problem is) and `urgency` (`low`, `normal` (default) or `urgent`):

```json
{
  "assetId": "6f0c2f5e-3a1d-4c47-9a53-1d8b8a0c2e11",
  "title": "Conveyor 3 belt slipping",
  "description": "Belt stalls under load every few minutes.",
  "location": "Packing hall, line 3",
  "urgency": "urgent"
}
```

Each request gets the account's next number (`WR-000001`, ...) and starts `open`. The reporter is taken from the session or token and cannot be set in the body: `requestedBy` is the member's user ID, or null when the workspace owner reported it (in a browser or with one of their API tokens), `requestedByName` is the reporter's display name (never an email address), and `requestedVia` is `session` or `api_token` with the token's `apiTokenId`. Limits:

- An open request for the same asset (or, without an asset, another asset-less one) whose title matches ignoring case, punctuation and spacing, reported in the last 24 hours, returns 409 DUPLICATE_REQUEST, so a line of operators reporting one fault opens one request. Callers who may read requests (every workspace role, and tokens holding work-orders:read) get the existing request's number in the message and its ID as `error.existingId`; a token with only requests:write is told that the problem is already reported, without either, since it cannot read requests.
- 1,000 open requests per account (409 OPEN_REQUEST_LIMIT) and 10,000 in all (409 STORAGE_LIMIT).
- 30 reports per hour per person, or per API token, across every workspace (429 RATE_LIMITED); refused reports count too.

GET `/work-requests` and GET `/work-requests/{id}` (work-orders:read) list and read requests. Filters: `status` (`open`, `accepted`, `declined`, or `decided` for either of the last two), `assetId`, `urgency`; `sort=triage` lists the most urgent first, then the oldest first, instead of the default newest first. Viewers read every request of the workspace, as they read every work order: there is no private queue, and reporters follow their own requests in the same list.

POST `/work-requests/{id}/accept` (work-orders:write) requires `version` and opens the work order in the same transaction, through the checks, the 5,000-order limit and the `work_order.created` audit and webhook of POST `/work-orders`. The order takes the request's title, its description followed by the location, its asset, maintenance type `corrective` and the more urgent of the priority its urgency suggests (low to `low`, normal to `medium`, urgent to `high`) and the one its asset's criticality class sets (A `high`, B `medium`, C `low`), so an urgent report stays urgent and a routine report on a class A asset is not left at medium; `title`, `priority`, `maintenanceType`, `dueAt` and `assetId` override them, and `note` is kept as the decision note. The response (201) is `{ workRequest, workOrder }`: the request is `accepted` with `workOrderId`, and the work order carries `workRequestId`. POST `/work-requests/{id}/decline` (work-orders:write) requires `version` and a non-blank `reason` (up to 1000), shown as `decisionNote`. Both record `decidedBy` (null for the owner), `decidedByName` and `decidedAt`; a stale version returns 409 VERSION_CONFLICT and a request that is no longer open 409 REQUEST_DECIDED. Requests are never edited or deleted.

Changes are audited as `work_request.created` (with `number`, `urgency` and `via`), `work_request.accepted` (with the `workOrderId` and `priority`) and `work_request.declined` (without the reason).

## Crafts and technicians

Crafts are the trades a workspace plans maintenance by, such as Mechanical, Electrical or Instrumentation. POST `/crafts` takes a `name` (1-60), unique in the workspace ignoring case (409 CRAFT_EXISTS); a workspace has at most 50 (409 STORAGE_LIMIT). GET `/crafts` lists every craft by name with `technicians`, the number of active technicians who hold it. PATCH `/crafts/{id}` renames or retires a craft with `version` (409 VERSION_CONFLICT). Crafts are never deleted and are referred to by name everywhere else in the API; a rename follows every technician and work order that holds the craft, and a retired craft stays where it was already used but cannot be given to anyone new (400 UNKNOWN_CRAFT, as for a name that does not exist).

A technician is someone who does the work: a member of the workspace, the owner included, or a contractor. POST `/technicians` takes either `memberId` (the member's user ID, as listed by GET `/account/team`) or `name` (1-80, for a contractor), plus `crafts` (up to 20 active craft names, each once) and `weeklyHours` (hours available for maintenance in a normal week, 0-168, default 40):

```json
{
  "memberId": "0b6c8f5e-2d3a-4f1b-9c7e-5a4d3b2c1e0f",
  "crafts": ["Mechanical", "Hydraulics"],
  "weeklyHours": 32
}
```

A `memberId` that is not the owner or a current member returns 404, like any record outside the workspace. Each member is a technician at most once, and contractor names are unique among the workspace's contractors ignoring case (409 TECHNICIAN_EXISTS). A workspace has at most 100 technicians (409 STORAGE_LIMIT), so one page lists them all. A technician reports its `kind` (`member` or `contractor`), `memberId` and `name`: a member is shown under their account name, which follows renames, and never by email address.

GET `/technicians` and GET `/technicians/{id}` (work-orders:read) list and read technicians by name; filter by `active` and by `craft` name. PATCH `/technicians/{id}` changes `crafts` (replacing the set; retired crafts already held may stay), `weeklyHours`, `active` and, for contractors only, `name` (400 MEMBER_NAME for a member), with `version`. Technicians are never deleted. When a member leaves the workspace or is removed, their technician record is made inactive in the same transaction (audited as `technician.updated` with `memberLeft: true`), and reactivating it before they rejoin returns 409 NOT_A_MEMBER.

Creating and changing crafts and technicians needs `assets:write`, held by planners, admins and the owner, since they are workspace configuration like the failure-code catalogue. Changes are audited as `craft.created`, `craft.updated`, `technician.created` (with `kind` and `memberId`; a contractor's name is not logged) and `technician.updated`.

## Assigning work

Work orders carry `assigneeId` (a technician), `craft` (the craft the work needs, by name) and `estimatedHours` (planned labour, above 0 and up to 10,000). POST `/work-orders` and PATCH `/work-orders/{id}` (work-orders:write) set them; on PATCH, omitting a field keeps it and `null` clears it. Responses add `assigneeName`, the technician's current name, and give `craft` under its current name.

- A new assignee must be a technician of the workspace (404 otherwise) and active (409 TECHNICIAN_INACTIVE). An inactive technician already on an order stays there until someone moves the work.
- When the order names a craft, whoever is assigned must hold it: setting either the assignee or the craft so that they do not match returns 409 CRAFT_MISMATCH. The craft is the skill the work needs, so capacity per craft and per person stays consistent.
- The craft must be active (400 UNKNOWN_CRAFT) unless the order already names it.
- The assignee can change only while the order is open or in progress, judged on the status the request leaves: 409 ORDER_CLOSED asks you to reopen completed or cancelled work first, so the record of who did finished work stays put. Craft and estimate can still be corrected.

Assigning is audited as `work_order.assigned` (with `assigneeId` and `previousAssigneeId`) and announced to `work_order.assigned` webhooks with the order; clearing the assignee is audited as `work_order.unassigned`. An order created with an assignee records `work_order.created` and then `work_order.assigned`. GET `/work-orders` filters by `assigneeId` and by `craft` name.

GET `/my-work` (work-orders:read) is the caller's own queue: the open and in-progress orders assigned to the technician record linked to the signed-in member in the active workspace, most urgent first by priority (critical first), then due date with undated orders last, then age, paginated with `limit` and `offset`. The response is a page of work orders plus `technician`, the caller's record, or null with no items when they have none. Every role may read it, viewers included. An API token acts as its owner, so it returns the owner's own work. Orders stay listed while the record is inactive, since nobody has taken the work over yet. Each technician reports `openOrders`, the open and in-progress orders assigned to them, and `openEstimatedHours`, the hours estimated for those orders.

## Weekly maintenance schedule

Work orders carry `scheduledWeek`, the ISO 8601 week the work is planned for, such as `2026-W46` (Monday to Sunday, counted in UTC like every server time), or null while the order waits in the backlog. POST `/work-orders` and PATCH `/work-orders/{id}` (work-orders:write) set it; on PATCH, omitting it keeps the week and `null` clears it. Weeks that do not exist, such as `2025-W53`, return 400. The week stays on completed and cancelled orders as a record of when the work was planned, and can still be corrected. Changes are audited as `work_order.scheduled` (with `week` and `previousWeek`) or `work_order.unscheduled` (with `previousWeek`). GET `/work-orders?scheduledWeek=2026-W46` lists one week's orders.

GET `/planning/capacity` (work-orders:read, every role) sets the hours the crew has against the work scheduled each week, for `weeks` weeks (1-12, default 4) from the current one. `weeks` lists each week with the Monday it `startsOn`; `totals`, each row of `crafts` and each row of `technicians` carry one `load` cell per week with `availableHours`, `plannedHours` (the estimated hours of open and in-progress orders scheduled that week), `orders` and `overloaded` (planned above available).

- A technician's weekly hours are shared equally among the active crafts they hold, so the crafts add up to the crew and someone who holds two crafts is never counted twice. Inactive technicians and retired crafts have no hours. `totals` is every active technician's hours against all scheduled work.
- Work that names no craft can be done by anyone, so it has a row with `craft: null` and `availableHours: null`, bounded only by `totals`.
- Every week counts in full, the current one included. Work without an estimate counts as 0 hours.
- `technicians` lists active technicians and inactive ones that still have work in the horizon, with 0 hours available.
- `backlog` is the open work with no week, or a week that has already ended (`pastWeek`): `orders`, `estimatedHours`, `unestimated` and `crewWeeks`, the weeks the whole crew needs to clear it (null without capacity), also per craft in `backlog.crafts`, where each craft's backlog is measured in weeks of that craft's capacity. `later` counts work scheduled after the horizon.
- `warnings` lists, each with a `code` and a plain `message`: `craft_unstaffed` (work needs a craft no active technician has hours for), `assignee_inactive`, `unestimated` and `past_week` counts, then each week's `crew_overloaded`, `craft_overloaded` (with `craft`) and `technician_overloaded` (with `technicianId`).

POST `/planning/schedule/level` (work-orders:write: technicians and above, since they can already move each order by PATCH) proposes a schedule for `weeks` weeks (1-12, default 4) from the current one that keeps every week within capacity. The body `{}` is a dry run of four weeks; nothing changes until it is applied.

- It levels open work that has an estimate and is unassigned or assigned to an active technician, with no week, a week that has ended or a week in the horizon: the 500 most urgent such orders, by priority (critical first), then the criticality class of the order's asset (A, B, C, then work on no assessed asset), then due date with undated work last, then age. Among work of one priority, a class A asset's work therefore takes the room before older work, or work due sooner, on a class C asset. Work in progress, work without an estimate, work assigned to an inactive technician, work scheduled after the horizon and orders beyond the 500 stay where they are, and their hours in the horizon are taken first. `skipped` counts the `unestimated`, `inactiveAssignee` and `overLimit` orders left alone.
- Each order must fit, in its week, the hours its craft, its assignee and the whole crew have left (as GET `/planning/capacity` counts them). An order keeps its week when it still fits there and that is not after the week it is due. Otherwise it goes to the earliest week with room on or before its due week, then back to its own week if that still fits, then to the earliest week with room at all, which makes it `late`.
- Work that fits nowhere is listed in `unplaced` with a `reason`: `too_large` (more hours than its craft, assignee or the crew has in a week) or `no_room` (more urgent work took every week it could use). An order scheduled inside the horizon loses its week, so no week stays overloaded; one with no week, or a week that has ended, keeps it.
- The response has `changes` (every order whose week changes, with its `riskClass`, `fromWeek`, `toWeek`, `late` and the `version` it was planned against), `unplaced`, `late` (levelled orders after their due week), `skipped`, `capacity` (the load once the changes are made, shaped like GET `/planning/capacity`) and `planId`, a SHA-256 of the weeks and of every change with its order version.

To apply, send the same `weeks` with `apply: true` and the proposal's `planId`. The schedule is computed again inside one transaction and written only if it is still exactly the proposal: when any of those orders, or the hours they were planned against, changed since, the answer is 409 VERSION_CONFLICT and nothing is written. Each moved order gets a new version and an audit event, `work_order.scheduled` or `work_order.unscheduled` with `levelled: true`, and the run is audited as `work_schedule.levelled` (with `weeks`, `changed` and `unplaced`). Applying is limited to 30 runs an hour for each API token or signed-in person and 120 for the workspace from every caller together (429 RATE_LIMITED); proposals are not.

## Service-level targets

Each workspace can set, for each priority, a response target (hours from opening a work order to starting it) and a resolution target (hours from opening it to completing it). Hours are wall-clock hours: there is no business calendar. GET `/sla/targets` (work-orders:read, every role) lists the four priorities, most urgent first, each with `responseHours` and `resolutionHours` (null for no target), `version` and `updatedAt`; a priority that never had targets has `version: 0`. PATCH `/sla/targets/{priority}` (assets:write: planners, admins and the owner, like crafts) changes them with the `version` that was read: an omitted target is kept and `null` removes it. Targets are 0.25-8,760 hours, and the response target cannot be longer than the resolution target, the stored one included (400 INVALID_SLA_TARGET); a stale version answers 409 VERSION_CONFLICT. Changes are audited as `sla_target.updated` with the priority, both targets and the new version.

Work orders report `sla`, a `response` and a `resolution` clock, each null when no target applies:

```json
{
  "response": {
    "targetHours": 2,
    "dueAt": "2026-10-28T10:00:00.000Z",
    "stoppedAt": "2026-10-28T09:12:00.000Z",
    "state": "met",
    "breachedAt": null
  },
  "resolution": {
    "targetHours": 24,
    "dueAt": "2026-10-29T08:00:00.000Z",
    "stoppedAt": null,
    "state": "at_risk",
    "breachedAt": null
  }
}
```

- Clocks run on corrective and unclassified work orders from the moment they are opened, whatever opened them: POST `/work-orders`, an accepted work request or an alert rule. Preventive and inspection work is opened ahead of its due date on purpose, so it has no clocks; its `dueAt` is its deadline.
- An order takes the targets of its priority when it is opened. Changing its `priority` or `maintenanceType` re-times the clocks still running, counted from when it was opened. A clock that stopped, breached or reached its due time keeps it, so lowering the priority never moves or hides a breach, and raising it never starts a clock on a milestone already reached. Changed targets apply to work opened afterwards; open work keeps the clocks it started with.
- Reclassifying corrective or unclassified work as `preventive` or `inspection` stops its running clocks; a clock that already stopped at its milestone keeps its result. Every change of `maintenanceType` is audited as `work_order.reclassified` with `maintenanceType`, `previousMaintenanceType`, `responseClockStopped` and `resolutionClockStopped`, and once either clock has breached, making the work planned is refused with 409 SLA_BREACHED, cancelled or not: late work stays measured as reactive work.
- Every change of `priority` is audited as `work_order.reprioritized` with `priority`, `previousPriority`, the due times it left (`responseDueAt`, `resolutionDueAt`) and had before (`previousResponseDueAt`, `previousResolutionDueAt`), `responseClockStopped` and `resolutionClockStopped`. A priority without a target for a running clock stops that clock; once either clock has breached, such a change is refused with 409 SLA_BREACHED, cancelled or not, while a priority that keeps measuring the work stays allowed and re-times what is still running.
- The response clock stops the first time the order goes `in_progress` and the resolution clock the first time it is `completed`, at `stoppedAt`. Reopening the order does not restart them. A cancelled order's clocks are not measured; reopening it resumes them from the time it was first opened.
- `state` is `on_track`, `at_risk` (in the last quarter of the target), `breached` (the due time passed before the clock stopped; `breachedAt` is that due time), `met` (stopped by the due time) or `cancelled` (the order was cancelled before the target was met or breached). States are worked out when the order is read, at the server's time.

A breach is recorded once per clock, as the audit event `work_order.sla_breached` (with `target`, `response` or `resolution`, and `dueAt`) and the webhook event of the same name. It is recorded when the account's work orders are read (GET `/work-orders`, `/work-orders/{id}`, `/my-work` and the workspace snapshot, at most 100 clocks of each kind per request), when the order itself is changed, before the change, so starting or completing it late counts, and by the background dispatcher, which wakes when the next running clock of any account falls due, so a breach is announced on time even when nobody is looking. The record is never repeated or removed: no later read, priority change or new target fires it again or takes it back. The audit event names no actor, whoever's request found the breach, and recording it does not change the order's `version`.

GET `/reports/sla` (work-orders:read, every role) reports compliance for the work orders opened in a window, `since` to `until` (default the 90 days before now, at most 366 days, ending no more than five minutes ahead; 400 INVALID_DATE_RANGE otherwise), optionally for one `assetId`, that carry a target. `overall`, each priority in `byPriority` (most urgent first), the 50 assets with the most breaches in `byAsset` (`name` is "No specific asset" for orders without one) and every UTC month of the window in `byMonth` (by the month the orders were opened) give `orders` and, for `response` and `resolution`, `met`, `breached` and `running` clocks, `compliancePercent` (met out of met and breached, null when there are neither), and `medianHours` and `p90Hours`, the time from opening to the first start or completion over the clocks that stopped, interpolated between ranks. Each clock counts as the order reports it at the time of the request, so work still open past its due time counts as breached; orders cancelled before a target was met or breached are left out. Overdue clocks are recorded before the report is built.

## Asset criticality

Each asset can carry one criticality assessment: consequence scores for `safety`, `environment`, `production` and `cost`, each from 1 (negligible) to 5 (catastrophic), a `likelihood` of failure from 1 (rare) to 5 (almost certain), and a `note` on the basis for the scores (up to 1000 characters). PATCH `/assets/{id}/criticality` (assets:write, planners and above) replaces the assessment and needs the `version` read, 0 for an asset never assessed (409 VERSION_CONFLICT otherwise). Every assessment is audited as `asset_criticality.assessed` with the five scores, `riskScore`, `riskClass`, `previousRiskClass` and `version`; the note stays out of the log.

- `consequence` is the worst of the four consequence scores and `riskScore` is `consequence` × `likelihood`, from 1 to 25, so an asset that could hurt someone is as critical as its safety score says.
- `riskClass` is `A` for a risk of 15 and above, `B` for 8 to 14 and `C` below 8. The database derives the risk and class from the scores, so filters, reports and the asset always agree.
- `defaultPriority` is the priority the class sets for new work on the asset: A `high`, B `medium`, C `low`. POST `/work-orders` without a `priority` uses it (medium for an asset never assessed or no asset), and accepting a work request without one takes the more urgent of it and the priority the request's urgency suggests; the order's service-level targets follow from that priority.

Assets report the latest assessment as `criticality` (null until the first one), with `assessedAt` and `assessedByName`, the account that recorded it. GET `/assets?riskClass=A`, GET `/work-orders?riskClass=A` (by the class of each order's asset as assessed now) and GET `/reliability/pareto?riskClass=A` narrow lists and failures to one class; work orders report it as `assetRiskClass`.

GET `/reports/criticality` (assets:read, every role) gives the workspace's risk profile. `matrix` has the 25 cells of the 5×5 risk matrix, from likelihood 5 down to 1 and consequence 1 up to 5 in each row, each with its `riskScore`, `riskClass` and the number of `assets` in it. `classes` gives, for A, B and C, `minimumRisk`, `defaultPriority`, the number of `assets` and up to 100 `items` with their scores, highest risk first (`truncated` when there are more); `unassessed` lists assets without an assessment the same way. Retired assets are left out. The report covers every asset, so asset-bound tokens cannot reach it.

## Lockout/tagout and permits to work

An asset can carry an energy isolation procedure: up to 30 ordered points, each with an `energyType` (`electrical`, `pneumatic`, `hydraulic`, `thermal`, `chemical`, `mechanical` or `gravity`), a `location` (1-150 characters), a `method` (1-300) and a `verification` step (1-300). GET `/assets/{id}/isolation-procedure` (assets:read) returns `{ assetId, points, version, updatedAt }` with each point's `position`; an asset that never had a procedure has no points and `version` 0. PATCH (assets:write, planners and above) replaces every point with `points` and needs the `version` read, 0 for the first save; an empty list removes the procedure. Changes are audited as `isolation_procedure.updated` with the number of points. While a permit on the asset is in force the procedure cannot change (409 PERMIT_OPEN), so the points people are working under never move.

Work on an asset with a procedure runs under a permit to work. POST `/permits` (assets:write) with `workOrderId` and an optional `note` (up to 1000) issues one for an open or in-progress order on such an asset (otherwise 409 ORDER_CLOSED or NO_ISOLATION_PROCEDURE), numbered per account as `PTW-000001`, and copies the procedure's points. An order has one permit in force at a time (409 PERMIT_OPEN) and at most 20 in all; an account keeps up to 10,000 (409 PERMIT_LIMIT, STORAGE_LIMIT). Issuing is audited as `permit.issued` with the class. A permit carries its work order and asset by ID and name, `riskClass`, the asset's criticality class when the permit was issued (null if it was not assessed then; a later reassessment does not change the record), the `procedureVersion` it copied, `status` (`issued` while in force, then `closed` or `cancelled`), the `note`, who issued and closed it and when, and `isolations`: each point with `applied`, `verified` and `removed`, null until recorded and then `{ by, at, recordedBy }`, the person named, the server's time and the account that recorded it. `isolated` is true while the permit is in force with every point applied and verified and none removed; `restored` while no point is applied without having been removed. GET `/permits` (work-orders:read) lists permits newest first, filtered by `status`, `assetId` or `workOrderId`, and GET `/permits/{id}` returns one.

POST `/permits/{id}/steps` (work-orders:write, technicians and above) records a `step`, `applied`, `verified` or `removed`, for the point at `position`, done `by` the person named (1-80 characters, as on their lock and tag), with the permit's `version`, and answers 201 with the permit. Points are applied in the procedure's order and removed in reverse; a point is verified after it is applied and before it is removed; each step is recorded once and never changed (409 ISOLATION_SEQUENCE). Steps are recorded only while the permit is in force (409 PERMIT_CLOSED), and a stale version returns 409 VERSION_CONFLICT, so a retried request never records a step twice. POST `/permits/{id}/close` (assets:write) with `version` closes the permit once every applied point is recorded removed (409 ISOLATION_APPLIED otherwise); a permit nothing was applied under can be closed the same way to withdraw it. Steps and closing are audited as `permit.isolation_applied`, `permit.isolation_verified`, `permit.isolation_removed` and `permit.closed` with the permit number, the position and its energy type; named people stay out of the audit log, which records the acting account.

Work orders report `isolation`: `required` when their asset has a procedure, and `permit`, the newest permit's `id`, `number`, `status`, `isolated` and `restored`. On PATCH `/work-orders/{id}`:

- Starting work on an asset with a procedure, or moving in-progress work onto one, needs the order's permit in force with every point applied and verified: 409 PERMIT_REQUIRED without a permit, ISOLATION_INCOMPLETE with the number of points still missing. The check is on where the work ends up, so work moved to an asset without a procedure as it starts needs none.
- While a permit is in force the order cannot be completed or moved to another asset (409 PERMIT_OPEN): record every isolation removed and close the permit first.
- Cancelling the order ends its permit as `cancelled`, audited as `permit.cancelled`. That hands the equipment back just as closing does, so it needs the same conditions: every applied point recorded removed (409 ISOLATION_APPLIED otherwise) and a caller who may close permits, assets:write for a token and planners and above in a workspace (403 PERMIT_AUTHORITY otherwise, even though the PATCH itself needs only work-orders:write). Work without a permit in force is cancelled as before. Closed and cancelled permits stay closed: reopened work needs a new permit to start.

Every path that opens work (POST `/work-orders`, accepted requests, schedules, usage-based plans and alert rules) opens it as `open`, so it all starts under the same rule, and the database refuses the same changes itself whatever writes them, including closing or cancelling a permit with a point still applied. No path deletes work orders, assets or permits. Work started before its asset had a procedure can still be completed, since no permit is in force to hold it. The app prints a permit at `/permits/{id}` (a page for a signed-in browser, not part of the API): its equipment, work and note, each isolation point with what has been recorded against it and blanks for the rest, and blanks for the issuer's, the person in charge's and the hand-back signatures. These records support a site's lockout/tagout practice; they do not lock anything.

## Capacity planning

POST /planning/calculate requires hours, machines, cycleSeconds, availability, performance, quality, activePower, idlePower and tariff. Ranges and formulas are documented in README and OpenAPI. It returns totalUnits, goodUnits, energy, dailyCost, nullable costPerGoodUnit and OEE. It does not automatically save a report. The browser planner uses the same pure calculation locally without authentication.

## Operational data

- Summary: assets, openWorkOrders, reports, reportsAwaitingReview, samplesReceivedLast24Hours, generatedAt. These are persisted account counts, not dashboard sample KPIs.
- Audit: paginated id/event/resourceId/metadata/createdAt. Passwords, tokens, report content and raw readings are not included. Mutations and audit rows commit together. No audit-delete API exists; operator retention pruning can remove old events.

## Errors and client behavior

| Status | Typical codes                                                                                          | Client action                                                        |
| ------ | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| 304    | (no body)                                                                                              | Use the copy whose ETag you sent in If-None-Match                    |
| 400    | VALIDATION_ERROR, INVALID_JSON, INVALID_QUERY, INVALID_TIMESTAMP, IMPORT_INVALID                       | Correct input; do not retry unchanged                                |
| 400    | INVALID_PRECONDITION, PRECONDITION_MISMATCH                                                            | Send one `W/"v<version>"` tag, only where conditional requests apply |
| 401    | AUTH_REQUIRED, INVALID_CREDENTIALS                                                                     | Sign in or correct credentials                                       |
| 403    | ORIGIN_REJECTED, REGISTRATION_DISABLED, ROLE_FORBIDDEN, INSUFFICIENT_SCOPE, PERMIT_AUTHORITY           | Match configured origin or obtain valid invitation                   |
| 404    | NOT_FOUND                                                                                              | Treat as missing/unavailable; foreign IDs intentionally look missing |
| 405    | METHOD_NOT_ALLOWED                                                                                     | Follow Allow and documented method                                   |
| 409    | VERSION_CONFLICT, IDEMPOTENCY_CONFLICT, INVALID_TRANSITION, STORAGE_LIMIT, ASSET_RETIRED, PLAN_CHANGED | Reload/reconcile or resolve resource/retention policy                |
| 412    | PRECONDITION_FAILED                                                                                    | Reload; reconcile with `currentVersion` before retrying              |
| 413    | BODY_TOO_LARGE                                                                                         | Reduce the actual streamed request size                              |
| 415    | UNSUPPORTED_MEDIA_TYPE                                                                                 | Use application/json                                                 |
| 429    | RATE_LIMITED                                                                                           | Back off using Retry-After; avoid retry storms                       |
| 500    | INTERNAL_ERROR                                                                                         | Retain requestId for operator diagnostics                            |
| 503    | BACKEND_UNAVAILABLE                                                                                    | Operator must fix configuration or storage                           |

Body byte caps: auth 8000, report create/patch 12000, report delete 1000, import 900000, assets 8000, work orders 12000, work requests 16000 (accept and decline 8000), crafts 2000, technicians 4000, SLA targets 2000, telemetry 256000, planning 8000, CSV imports 1600000. Schema field bounds can reject smaller payloads too. Read limits apply to the real stream even if Content-Length is absent or false.

Private API traffic also uses a 120/minute account cap. Login, registration and password changes have separate persisted limits detailed in README. Costly operations (applying imports and levelled schedules, import dry runs, stock, energy and scorecard analyses, asset health indexes, audit verifications, audit stream pages and work requests) also have budgets of their own for each API token and each signed-in person, which follows the person into every workspace they act in, so a member never spends the owner's budget or another member's. Applied imports and levellings, whose changes all land in one workspace's records and audit chain, and audit verifications, which each walk that chain whole, also share a workspace ceiling of four callers' budgets, which no one caller can reach. Each section gives its numbers; README lists them all. No Retry-After guarantee is provided for infrastructure/proxy failures outside this application.

## Caching and conditional requests

Every successful GET other than a file download carries a strong `ETag`: the quoted SHA-256 of the serialized `data` member, or of the whole body for audit stream pages in NDJSON or CEF. Two reads of unchanged content carry the same tag, although their `requestId` differs. Reads are `Cache-Control: private, no-cache` with `Vary: Authorization, Cookie`: your own client may keep them but must revalidate before each use, and proxies and other shared caches must not store them. Send the tag back in `If-None-Match`; while the content is unchanged the answer is `304 Not Modified` with no body, carrying `ETag`, `Cache-Control`, `Vary`, nosniff and `X-Request-ID`. Comparison is weak, so a `W/` prefix, a list of tags or `*` work too.

File downloads, the responses sent with `Content-Disposition: attachment` (the account export, the report CSV export and the import templates), are no-store and carry no ETag, and If-None-Match on them is ignored: browsers open them as plain links, so a shared terminal would otherwise keep the account's records in its cache after the person leaves.

The operation runs before the comparison: a record you may not read answers 403 or 404 whatever the tag, and a 304 still counts towards the 120/minute limit. Writes, errors and every other status stay no-store, and the responses that show a secret once (a new API token, a webhook secret on creation or rotation, an invitation code, two-factor setup and recovery codes) never carry ETag or Last-Modified. If-None-Match on anything but GET answers 400 INVALID_PRECONDITION. Signing out sends `Clear-Site-Data: "cache"`, so the browser drops what it kept.

The tag is a digest of the content, not the record version: alert occurrences and peaks, meter readings and webhook delivery status change without a new version, and a version tag would let a client keep a stale copy.

```sh
curl -si "$APP_ORIGIN/api/v1/work-orders?status=open" \
  -H "Authorization: Bearer $FACTORYMIND_API_TOKEN" | grep -i '^etag'
# etag: "9b1f...c07e"
curl -si "$APP_ORIGIN/api/v1/work-orders?status=open" \
  -H "Authorization: Bearer $FACTORYMIND_API_TOKEN" \
  -H 'If-None-Match: "9b1f...c07e"'
# HTTP/1.1 304 Not Modified
```

### Conditional updates

Records with an optimistic `version` (assets, work orders, meter plans, alert rules, alerts, maintenance schedules, production runs, parts, purchase orders, reports, webhooks, crafts, technicians, SLA targets, isolation procedures and criticality assessments) accept `If-Match: W/"v<version>"` on PATCH and DELETE in place of the body `version`; build it from the `version` of the record you read. The tag is weak because it names the record's editable state, not the bytes of a response. Under If-Match the body may leave `version` out and a DELETE needs no body or Content-Type; when both are sent they must agree (400 PRECONDITION_MISMATCH). A stale version answers `412 PRECONDITION_FAILED` with the stored `error.currentVersion` and changes nothing: reload, reconcile and retry with the new tag. Without If-Match the body version works as before, and a stale one answers 409 VERSION_CONFLICT, also with `currentVersion`.

SLA targets, an asset's isolation procedure and its criticality assessment exist for every priority or asset and read as version 0 until first saved. `W/"v0"` saves one only while nobody has, and until then a conflict reports `currentVersion` 0. Every other record starts at version 1 and refuses `W/"v0"` with 400 INVALID_PRECONDITION.

Only the weak version tag is accepted. A list, `*`, the strong ETag of a read, or If-Match on a read, a create or an unversioned record answers 400 INVALID_PRECONDITION rather than being ignored, so a client never believes a write was protected when it was not. Actions that carry a version in their body (work-request accept and decline, purchase-order receipts, webhook secret rotation, permit steps and closing) keep it there: they change a record, but their target is the action, which has no representation to match.

```sh
curl -s "$APP_ORIGIN/api/v1/assets/$ASSET_ID" \
  -H "Authorization: Bearer $FACTORYMIND_API_TOKEN" | jq .data.version
# 3
curl -si -X PATCH "$APP_ORIGIN/api/v1/assets/$ASSET_ID" \
  -H "Authorization: Bearer $FACTORYMIND_API_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'If-Match: W/"v3"' \
  -d '{"status":"maintenance"}'
# HTTP/1.1 200 OK, with "version":4 in the body
# Sent again, the same request finds version 4:
# HTTP/1.1 412 Precondition Failed
# {"error":{"code":"PRECONDITION_FAILED","message":"This asset changed. Reload before editing.","currentVersion":4},"requestId":"..."}
curl -si -X DELETE "$APP_ORIGIN/api/v1/reports/$REPORT_ID" \
  -H "Authorization: Bearer $FACTORYMIND_API_TOKEN" \
  -H 'If-Match: W/"v2"'
# HTTP/1.1 204 No Content
```

The browser workspace keeps reading with `cache: 'no-store'` and sends the body version. It re-reads after its own writes, when the content has changed anyway, and a shared shop-floor terminal is better off not keeping account data in its cache.

## Integration cautions

Use HTTPS outside localhost. Protect cookie jars, databases, exports and backups. Polling, pagination and retries must respect limits. Ownership is per account, not a shared organization. Signed webhooks (below) push alert, work-order, work-request and stock events; there are no push notifications or real-time subscriptions. Webhook delivery is at least once, so receivers must deduplicate on `X-FactoryMind-Delivery`, and polling `/alerts?status=active` remains the authoritative view of open conditions. Do not infer other capabilities from resource names.

## Integration API tokens

Session-only operations:

| Method | Path              | Input / result                                                                                                                      |
| ------ | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| GET    | /auth/tokens      | Newest 200 metadata entries in `items`                                                                                              |
| POST   | /auth/tokens      | `name`, `password`, `expiresInDays`, `scopes`, optional nullable `assetId`; returns 201 with `token` metadata and one-time `secret` |
| DELETE | /auth/tokens/{id} | Idempotently revokes the owned token; returns metadata                                                                              |
| DELETE | /auth/tokens      | Revokes all account tokens; returns `revoked` count                                                                                 |

Name: 1-80 characters; expiry: integer 1-90 days; scopes: unique nonempty array. Limits: 20 active tokens; five creation attempts per 15 minutes; 60 API requests per minute per token and 120 per minute per account. Current password proof is required for creation. Password replacement revokes every token. Browser logout does not. Full secrets are returned once; listings contain only metadata, a prefix and timestamps.

| Scope              | Operations                                                                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| assets:read        | List/get owned assets                                                                                                                        |
| assets:write       | Create/edit owned assets, isolation procedures; import assets from CSV; failure codes, crafts, technicians, SLA targets; issue/close permits |
| telemetry:read     | List telemetry, summaries, anomaly scans; energy performance                                                                                 |
| telemetry:write    | Ingest telemetry                                                                                                                             |
| reports:read       | List/get/export reports                                                                                                                      |
| reports:write      | Create/import/edit/delete reports                                                                                                            |
| work-orders:read   | Work orders, requests, schedules, reliability, costs, crews, capacity, SLA, permits, scorecard                                               |
| work-orders:write  | Work orders, schedules, runs, levelling; labor; accept/decline requests; isolation steps                                                     |
| planning:calculate | POST /planning/calculate and /planning/line                                                                                                  |
| summary:read       | GET /summary                                                                                                                                 |
| audit:read         | GET /audit; verify and stream the audit hash chain                                                                                           |
| alerts:read        | List/get alert rules and alerts                                                                                                              |
| alerts:write       | Create/edit/delete rules; change alert status                                                                                                |
| production:read    | List/get production runs; OEE report; energy performance                                                                                     |
| production:write   | Record/edit/delete production runs                                                                                                           |
| inventory:read     | List/get parts and their stock ledger; stock optimisation                                                                                    |
| inventory:write    | Parts, stock movements, issue/return to orders; CSV import; apply stock                                                                      |
| requests:write     | POST /work-requests (report a problem)                                                                                                       |

Each operation's required scope is also published as `x-required-scope` in OpenAPI. Operations that read beyond it list the further scopes a token needs in `x-additional-scopes`: production:read for energy performance, inventory:read and production:read for the maintenance scorecard.

Optional asset binding accepts only assets:read, telemetry:read, telemetry:write, alerts:read and work-orders:read; the last two reach only the bound asset's health index. It filters asset listing and rejects other asset IDs with 404. All scopes retain account ownership checks. Tokens cannot call /auth routes. Send only `Authorization: Bearer <secret>`; query-string tokens are ignored. Cookie plus Authorization returns 400 AMBIGUOUS_CREDENTIALS. Invalid/expired/revoked tokens return 401 INVALID_TOKEN. Missing permissions return 403 INSUFFICIENT_SCOPE. These errors carry a Bearer WWW-Authenticate challenge. This is opaque API-token authentication, not an OAuth authorization server.

## Replay-safe batches and summaries

Add optional `batchId` (UUID) to a telemetry samples payload. Retain it for retries. Success data is `{accepted: number, replayed: boolean}`. The same account/asset/batch ID and normalized samples return the original count without another insert or audit event; changed content returns 409 IDEMPOTENCY_CONFLICT. Samples retain their array order; metric keys and timestamp offsets are normalized for comparison. Failed batches roll back both readings and the marker. Omitting batchId preserves append behavior. Up to 100,000 replay markers per account are retained until db:prune removes markers older than its retention window (default 90 days). Retries after pruning are treated as new batches.

GET `/assets/{id}/telemetry/summary` requires `metric` (1-64 trimmed characters), optional `bucket=hour|day` (default hour), and optional ISO `since`/`until`. Defaults: until now, since 24 hours before until. Hour ranges are limited to 31 days, day ranges to 366; since must not exceed until and until cannot exceed now by more than five minutes. Invalid ranges return 400 INVALID_DATE_RANGE. Bounds are inclusive. Account ownership or telemetry:read scope is required.

Success data: `assetId`, `metric`, `bucket`, normalized UTC `since`/`until`, `totals` and `buckets`. Totals contain `count`, `min`, `max`, `average`; each observed bucket adds UTC `start`. Overall mean is weighted by reading count. Missing metrics and empty buckets are omitted. Empty totals use count 0 and null min/max/average. Metric names are literal keys; units are caller-defined. Maximum results: 745 hourly or 367 daily observed buckets when inclusive boundaries span the allowed range.

## Maintenance attention and telemetry freshness

GET `/summary` retains its existing totals and adds account-wide `maintenance`, `assetStatus` and `telemetryHealth` objects. The workspace displays these values from the backend, independent of the newest-100 list limit.

- `maintenance.overdue`: open/in-progress orders with dueAt strictly before generatedAt.
- `maintenance.dueNext24Hours`: open/in-progress orders due from generatedAt through 24 hours later, inclusive.
- `maintenance.critical`: open/in-progress critical orders, including those without a due date.
- `maintenance.unscheduled`: open/in-progress orders with no due date.
- `assetStatus`: counts of active, maintenance, offline and retired records.
- `telemetryHealth.assetsWithoutRecentSamples`: non-retired assets with no sample recorded between generatedAt minus 24 hours and generatedAt, inclusive. A recently uploaded old reading and a future-dated sample do not establish freshness. `windowHours` is 24.

Counts overlap intentionally: a critical overdue order contributes to both counters. Closed orders do not contribute to maintenance attention. Empty accounts return zeros. Existing summary:read integration scope applies. Indicators describe persisted records, not a machine safety determination, notification service or proof of connectivity.

GET `/work-orders` now combines optional `priority=low|medium|high|critical`, `assetId=<uuid>`, `dueBefore=<ISO timestamp>` and existing `status`, `limit`, `offset` filters. Dates normalize to UTC; dueBefore is exclusive and excludes undated records. Foreign asset IDs return empty lists without revealing whether the asset exists. `sort=due` orders dated work earliest first, undated last, then creation time and ID descending for deterministic ties. Default `sort=newest` preserves existing behavior. The total uses the same filters as the page.

```sh
curl --get "$APP_ORIGIN/api/v1/work-orders" \
  -H "Authorization: Bearer $FACTORYMIND_API_TOKEN" \
  --data-urlencode 'status=open' \
  --data-urlencode 'priority=critical' \
  --data-urlencode 'sort=due' \
  --data-urlencode 'limit=50'
```

Use work-orders:read scope for this query; restricted asset tokens retain their existing restrictions. Offset pagination is not a stable snapshot under concurrent writes.

## Condition monitoring alerts

Alert rules watch one numeric telemetry metric on one owned asset. POST `/alert-rules` accepts `assetId`, `name` (1-120), `metric` (1-64, the literal reading key), `operator` (`gt`, `gte`, `lt`, `lte`), finite `threshold`, optional `severity=warning|critical` (default warning), `enabled` (default true) and `createWorkOrder` (default false). Accounts may keep 200 rules. PATCH requires `version` plus at least one changed field; omitted fields keep their stored values. Changing `metric`, `operator` or `threshold` resolves the rule's active alert (audit reason `rule_changed`), so the next breach opens a new alert with the new condition; other edits leave it open. DELETE requires `version`, resolves the rule's active alert (reason `rule_deleted`) and keeps alert history with `ruleId: null`.

Enabled rules are evaluated inside the telemetry ingestion transaction, in recorded-time order, for every newly stored sample that contains the metric. Replayed batches are not evaluated again, and alerting never rejects telemetry.

- At most one active (open or acknowledged) alert exists per rule. The first breach opens it; later breaches increase `occurrences`, update `lastValue`/`lastSeenAt` when newer, and track `peakValue` (maximum for gt/gte, minimum for lt/lte).
- A non-breaching sample recorded after the latest breach sets `clearedAt` (the earliest such sample is kept). The alert stays active until an operator resolves it. A breach recorded after `clearedAt` clears it again and returns an acknowledged alert to open (`alert.reopened` audit event, version incremented). Late samples older than the latest breach or recovery update counts and peaks but never undo a newer recovery.
- With `createWorkOrder`, opening an alert also opens a linked asset work order (`critical` for critical rules, `high` for warnings). The order is skipped, not failed, when the account work-order limit is reached.
- PATCH `/alerts/{id}` with `status` and `version` moves open to acknowledged or resolved, and acknowledged back to open or to resolved. Resolved alerts are final; a later breach opens a new alert. Status changes increment `version`; breach updates do not.
- GET `/alerts` filters by `status` (`active` means open or acknowledged), `severity` and `assetId`, ordered by latest breach. GET `/summary` adds `alerts.open`, `alerts.acknowledged` and `alerts.critical` (active critical alerts).
- Up to 10,000 resolved alerts per account are kept; opening a new alert beyond that recycles the oldest resolved one. `db:prune` removes resolved alerts older than its retention window.

Alerts describe stored readings against user-entered thresholds. They are not a safety system, do not notify anyone and do not act on equipment.

## Telemetry anomalies and drift

GET `/assets/{id}/telemetry/anomalies` screens one metric's stored readings. It requires `metric` and accepts ISO `since`/`until` (default the 7 days before now; at most 31 days, ending no more than five minutes ahead; otherwise 400 INVALID_DATE_RANGE), `cutoff` (2-10, default 3.5) and an optional numeric `projectTo`. Account ownership or telemetry:read scope is required; asset-bound tokens may analyze their asset.

- The newest 5000 readings in the window are analyzed in recorded order; `truncated` is true when older readings were left out.
- `baseline` uses the median and a robust spread: the median absolute deviation divided by 0.6745 (`mad`), or, when more than half of the readings are identical, the mean absolute deviation times 1.2533 (`mean-absolute-deviation`). Fewer than 8 readings (`insufficient`) or identical readings (`constant`) produce no scores.
- Each reading's `score` is (value - median) / spread, the Iglewicz-Hoaglin modified z-score. Readings with an absolute score above `cutoff` are reported with `direction` high or low. `anomalyCount` counts all of them; `anomalies` lists up to 500 of the strongest in recorded order.
- `trend` is an ordinary least-squares line of value against time with `slopePerHour`, `intercept` (at the first analyzed reading) and `rSquared`, or null with fewer than two distinct times. With `projectTo`, `projectedCrossingAt` estimates when the fitted line reaches that level if it is moving towards it within a year, otherwise null.

Scores and projections describe stored numbers for screening and inspection planning. A straight-line extrapolation is not a remaining-useful-life model or a failure prediction.

## Work-order lifecycle and reliability

Work orders accept an optional `maintenanceType` of `corrective`, `preventive` or `inspection` (null means unclassified) on create and PATCH, and GET `/work-orders` filters by it. Alert-opened orders are corrective. Responses add `maintenanceType`, `startedAt` and `completedAt`. Moving to in_progress sets `startedAt`; completing sets `completedAt`; reopening clears both and cancelling clears `completedAt`. Orders completed before this version have no recorded times and do not affect repair-time figures.

GET `/reliability` (work-orders:read) accepts ISO `since`/`until` (default the 90 days before now; up to 366 days, ending no more than five minutes ahead) and an optional owned `assetId`. It returns:

- `corrective.failures`: corrective work orders linked to an asset, created in the window and not cancelled (cancel false alarms to exclude them).
- `corrective.mttrHours` and `medianRepairHours`: start-to-completion hours of asset-linked corrective orders completed in the window (`repairsCompleted`).
- `corrective.mtbfHours`: observed asset hours divided by failures. Observed hours run from the later of the window start and asset registration to the window end; retired assets without failures in the window are left out. `availabilityPercent` is MTBF / (MTBF + MTTR) x 100.
- `preventive`: completed preventive orders, how many had a deadline and how many finished by it (`compliancePercent`).
- `plannedWorkPercent`: preventive share of completed preventive and corrective orders. `unclassifiedCompleted` counts completed orders without a type, which are excluded.
- `meanResponseHours`: creation-to-start hours of orders started in the window.
- `backlog`: current open and in-progress orders and their age now, independent of the window.
- `assets`: up to 50 assets with failures, most failures first, with per-asset observed hours, MTBF, MTTR and availability.

Values are rounded to two decimals; empty inputs yield null rather than zero. These indicators assume continuous operation and the accuracy of recorded statuses. They are not measured machine runtime, OEE or a statutory availability figure.

## Preventive maintenance schedules

POST `/maintenance-schedules` creates a recurring plan: `title` (1-160), optional `assetId` (owned, nullable), `description` (default empty), `priority` (default medium), `maintenanceType` (`preventive` default, or `inspection`), `intervalDays` (1-3650), `leadDays` (0-365, shorter than the interval; default 0), `firstDueAt`, `active` (default true) and the planned work each generated order starts with: `craft` (a craft name from GET `/crafts`, matched ignoring case) and `estimatedHours` (above 0 and up to 10,000), both optional. The craft must be active when it is set (400 UNKNOWN_CRAFT); one retired later stays on the schedule, and on the orders it opens, until it is changed. On PATCH, `null` clears either field. Accounts keep up to 500 schedules. PATCH requires `version` and also accepts `nextDueAt` to move the next occurrence; DELETE requires `version` and leaves generated orders in place with `scheduleId: null`. Listing puts active schedules first, soonest due first.

POST `/maintenance-schedules/run` opens work orders and returns `generated` (`scheduleId`, `workOrderId`, `dueAt`), `skippedOccurrences`, `skippedRetiredAssets` and `limited`. For each active schedule whose `nextDueAt` minus `leadDays` has arrived:

- The pending occurrence becomes an open work order with the schedule's title, description, priority, type, asset, craft and estimate, `dueAt` equal to the occurrence and `scheduleId` set. The order is unassigned and has no scheduled week, so its estimate joins the backlog that GET `/planning/capacity` reports until it is planned.
- Later occurrences that are already in the past are skipped and counted rather than flooding the backlog, so a long-idle schedule yields one overdue order. If the next future occurrence is within the lead time it is opened too.
- `nextDueAt` advances past everything generated or skipped, and `lastGeneratedAt` records the run.
- Schedules for retired assets do not run and keep their dates. Generation stops with `limited: true` at the account work-order limit.

A unique (schedule, due date) index makes runs idempotent, including retries and concurrent calls. Nothing runs in the background; call the endpoint from your scheduler with a work-orders:write token to automate it. Generated orders feed preventive compliance in `/reliability`.

## Line bottleneck analysis

POST `/planning/line` (planning:calculate) models a serial line from `hours` (0.1-24), 1-30 `stations` and an optional daily `demand`. Each station has `name`, `cycleSeconds` (ideal seconds per unit on one machine), whole `machines`, `availability` percent and optional `yield` percent (default 100). Nothing is saved; the browser page at /dashboard/line runs the same calculation locally without an account.

- Station capacity per hour = machines x 3600 / cycleSeconds x availability.
- Scrap leaves the line after the station that produces it, so a station's good-output ceiling is its capacity times the yield of itself and every later station. The lowest ceiling is the `bottleneck` and sets `throughputPerHour`; `dailyGoodUnits` is its floor over the day.
- `requiredInputPerHour` and `utilizationPercent` describe each station's load at that throughput (null for a stopped station). `nextConstraint` is the ceiling reached if the bottleneck were relieved.
- `balanceEfficiencyPercent` is the sum of seconds per good unit across stations divided by the station count times the slowest station, or null when a station produces no good output.
- With `demand`: `taktSeconds` = hours x 3600 / demand, `gapUnits` and `meetsDemand` compare daily output, `shortStations` lists every station whose ceiling is below the required rate, and `bottleneckMachinesNeeded` is the bottleneck machine count that would meet demand at current performance (null when it produces nothing).

The model is steady state. Buffers, blocking, starving, changeovers, shared operators and variability are not modeled, so real throughput is usually lower.

## Workspace snapshot

GET `/account/workspace` (browser session only) returns everything the server workspace page shows: `summary`, and pages of `assets`, `workOrders`, `reports`, `alertRules`, active `alerts`, `maintenanceSchedules`, `parts` and `purchaseOrders` (newest 100 each, in the same shape as their own endpoints), the triage queue `workRequests` (up to 100 open requests, most urgent and then oldest first), every craft (`crafts`) and technician (`technicians`), the signed-in member's own `myWork` (up to 100, as GET `/my-work` returns it), `people` (the owner and current members by user ID and name, to link as technicians; empty for roles without assets:write, and never with email addresses), `capacity` (GET `/planning/capacity` for the default four weeks), `slaTargets` (GET `/sla/targets`), `permits` (up to 100 permits in force, newest first, as GET `/permits?status=issued` returns them), `criticality` (GET `/reports/criticality`) plus the 20 newest `audit` events. Overdue service-level clocks are recorded before the lists are read. It counts as one request against the 120-per-minute account budget, so refreshing after each change no longer exhausts it.

## Account data export

GET `/account/export` (browser session only; tokens receive 403 SESSION_REQUIRED) downloads `factorymind-account-export.json`. The document has `format: "factorymind.account-export"`, `formatVersion: 1`, the current `schemaVersion`, `exportedAt`, the `account` user object, and every owned asset, work order, work request, craft, technician, maintenance schedule, usage-based plan (`meterPlans`), alert rule, alert, report, production run, spare part, purchase order, API-token and webhook metadata entry in the same shapes as the API, plus the service-level targets of each priority (`slaTargets`), every saved isolation procedure (`isolationProcedures`), every permit without its isolation records (`permits`) and `team` (members and pending invitations, without codes); assets carry their `criticality` assessment (null when never assessed) and permits the class recorded when they were issued; work orders carry their `sla` clocks as of the export; audit items carry `actorId` when a member acted. `telemetry.items` holds the newest 20,000 samples and `audit.items` the newest 5,000 events; `partTransactions`, `purchaseOrderLines` (newest orders first), `laborEntries`, `checklistItems` and `permitIsolations` (each with its `permitId`, newest permits first) each hold up to 20,000 rows. Every bounded list has a `truncated` flag. Password hashes, session tokens, token secrets or hashes and webhook signing secrets are never included. The document is read inside one transaction, so it is a consistent snapshot. Exports are limited to five per hour per account and are audited as `account.exported`. Requests whose `Sec-Fetch-Site` header is `cross-site` or `same-site` receive 403 ORIGIN_REJECTED before the budget is used, so other sites cannot exhaust it through top-level navigation. Treat the file as confidential: it contains the account's operational records.

## Production runs and measured OEE

POST `/production-runs` (production:write) records what an owned, non-retired asset produced: `startedAt`, `endedAt` (after the start, at most seven days later and no more than five minutes in the future), `plannedMinutes` (scheduled production time inside the run, excluding planned stops, at most the run duration), `downtimeMinutes` (default 0, at most planned), optional `downtimeReasons` (`[{reason, minutes}]`, up to 50, each reason once, summing to at most the downtime), `idealCycleSeconds` (fastest possible seconds per unit), whole `totalCount` and `goodCount` (good at most total) and `notes`. Total units at the ideal cycle time must fit into the run time (planned minus downtime). Incoherent runs return 400 INCONSISTENT_RUN with an explanation; retired assets return 409 ASSET_RETIRED. Accounts keep up to 20,000 runs. PATCH revalidates the merged run and requires `version`; DELETE requires `version`. Listing filters by `assetId` and inclusive `since`/`until` on `startedAt`, newest first.

Every run carries `oee` figures, and GET `/oee` (production:read) combines runs that started in a window (default the 30 days before now, up to 366 days) overall, per asset (up to 50, lowest OEE first) and per UTC start day:

- `availabilityPercent` = run time / planned time; `performancePercent` = ideal time of all units / run time; `qualityPercent` = ideal time of good units / ideal time of all units; `oeePercent` = ideal time of good units / planned time.
- Weighting quality by ideal time keeps OEE equal to availability x performance x quality when runs with different cycle times are combined. Ratios with a zero denominator are null.
- `losses` splits planned time into minutes stopped (`availabilityMinutes`), running below ideal speed (`performanceMinutes`) and spent on rejected units (`qualityMinutes`); together with `fullyProductiveMinutes` they add up to `plannedMinutes`.
- `downtime` is a Pareto of downtime minutes by reason, largest first with share and cumulative share. Downtime not explained by reasons appears as `Unclassified`.

Figures are only as accurate as the recorded times and counts; FactoryMind does not read them from machines.

## Energy performance indicators

GET `/energy/performance` (telemetry:read, and production:read as well) reports energy performance indicators in the sense of ISO 50001 and ISO 50006: energy per good unit by day and by week, and energy compared with a baseline model of what the production needed. It needs `assetIds`, 1-20 owned assets whose meters are summed (the energy boundary), and `metric`, the telemetry reading key. Optional parameters are `outputAssetIds` (1-20 owned assets whose production runs count as output, default `assetIds`; for a line metered machine by machine but counted at its last station, name only that station so its output is not counted several times), `measure` (`counter`, the default, for a cumulative energy counter such as kWh, or `power` for power samples such as kW), the periods `baselineStart`, `baselineEnd`, `reportingStart` and `reportingEnd` (inclusive UTC days, `YYYY-MM-DD`) and `confidence` (`0.9`, `0.95` or `0.99`, default `0.95`). Lists are comma-separated, each asset once. By default the reporting period is the 28 days to yesterday, the last whole day, and the baseline the 56 days before it; each missing end is worked out from the next one. The baseline lasts 10-366 days and ends before the reporting period, which lasts 1-366 days, ends no later than today and lies at most 732 days after the baseline start; anything else is 400 INVALID_DATE_RANGE. Nothing is stored: the parameters are echoed in `parameters`.

Energy is in the counter's own unit, or in the power unit times hours (kWh from kW). A counter's energy between two readings is its rise. A reading below the one before is a reset (a replaced meter, a controller restart or a rollover), handled as [usage-based maintenance](#usage-based-maintenance) handles one: the stretch across it is neither counted negative nor guessed but left unmeasured, and counting resumes from the new reading. Power is integrated by the trapezoidal rule. Readings at the same instant are merged (a counter keeps the largest, power their mean). Readings more than 26 hours apart for a counter (one read daily still covers every day) or 2 hours apart for power leave a gap: the energy of a long silence cannot be placed in days. `data.assets` counts each asset's `readings`, `resets` and `gaps`.

Energy and the good units of the output assets' runs are spread over UTC days in proportion to time, so a night shift counts on both days it touches. A day is measured only when every asset's readings cover all 24 hours of it, since a sum with one meter silent would understate it; `daily[].coverage` gives the share covered, and unmeasured days have a null `energy`. Days without production count as output 0: they show the base load. Scrap is not credited, as in energy per good unit: units made and rejected use energy without adding output.

The measured baseline days fit daily energy = b₀ + b₁·good units by ordinary least squares. `model` gives the `intercept` (b₀, the base load of a day without production) and `slope` (b₁, the energy of one more good unit), each with its `standardError`, `tStatistic` and two-sided `pValue` from Student's t with n - 2 degrees of freedom, `rSquared`, the `residualStandardError` of a day and the baseline's `production` range. It needs 10 measured baseline days with production that varies; otherwise `status` is `insufficient-data`, `reason` is `too-few-days` or `no-production-variation`, `model` and the comparisons are null, and `interpretation` says what is missing (silent meters, resets, gaps or flat output). A rule of thumb for trusting the model, which `interpretation` applies, is R² of at least 0.75 and a slope significant at 5%; below that, other drivers such as shifts, weather or product mix matter too.

Each measured day gets its `expected` energy for its output with the prediction interval `lower`-`upper` at `confidence`, ŷ ± t·s·√(1 + 1/n + (x - x̄)²/Sxx), and a `flag` of `above` or `below` when it lies outside; baseline days are flagged the same way, which points out unusual days in the baseline itself. `cusum` is the running sum of actual less expected energy over measured days from the baseline start: it ends the baseline at 0 by construction, and a steady fall afterwards is a steady saving. `extrapolated` marks output outside the baseline's range, where the model is least reliable. `weekly` adds up the measured days of each ISO week (starting on Monday) within each period, with `days` saying how many were measured. `baseline` and `reporting` total the measured days; the reporting totals add the `expected` energy and energy per unit, the `savings` (expected less actual, positive when energy was saved), `savingsPercent` and the interval `savingsLower`-`savingsUpper`, from the variance of the expected total plus one residual variance per day, which treats days as independent. When the interval excludes 0, performance has changed.

Readings removed by `db:prune` (older than its retention window, 90 days by default) can no longer be analysed, so keep the window longer than the two periods together. At most the account's 100,000 stored telemetry samples and 20,000 production runs are read, about half a second at those limits, so each API token or signed-in person can run 20 analyses a minute; more answer 429 RATE_LIMITED with Retry-After, while requests refused for their parameters or assets are not counted. Asset-bound tokens cannot call it, and a token without production:read is refused with 403 INSUFFICIENT_SCOPE. Missing or foreign assets are 404; unknown or malformed parameters, an empty, duplicated or longer list are 400 VALIDATION_ERROR.

## Spare parts inventory

POST `/parts` (inventory:write) adds a part: `sku` (1-64, unique per account regardless of case; duplicates return 409 DUPLICATE_SKU), `name`, `unit` (default `each`), `unitCost`, optional `initialQuantity` (recorded as an "Opening balance" receipt), `reorderPoint`, `reorderQuantity` (0 for none, otherwise at least 0.001, like meter intervals) and `location`. Accounts keep up to 5,000 parts. PATCH edits details with `version`; it cannot change stock. Setting `unitCost` revalues the part and is audited as a revaluation. Deactivated parts stay listed and keep their history.

Stock changes only through movements, each stored in the part's ledger with its signed `quantity`, `unitCost` and `balanceAfter`:

- `receive` (POST `/parts/{id}/transactions`): positive quantity at an optional `unitCost` (default the current average). The part's cost becomes the moving average of the stock on hand and the receipt.
- `adjust`: a signed count correction with a required `note`, valued at the current average.
- `issue` and `return`: parts booked against work orders (see below).

Movements that would leave negative stock return 409 INSUFFICIENT_STOCK. Each part reports `onOrder` (the quantity still expected on ordered and partly received purchase orders), `belowReorderPoint` (active, reorder point above zero and stock at or below it, whatever is on order), `reorderNeeded` (active, reorder point above zero and stock plus `onOrder` at or below it), `suggestedOrderQuantity` and `stockValue`. The suggestion lifts stock plus `onOrder` above the reorder point, so a delivery never lands the part back on it: the fewest whole multiples of `reorderQuantity` that clear the gap when one is set, otherwise the gap plus one unit, and 0 when no reorder is needed. With a reorder point of 10, a reorder quantity of 4 and 2 in stock, it is 12. It never exceeds 1e9, the most a purchase order line takes. GET `/parts` lists by name and filters by `search` (SKU or name), `lowStock` (on-hand stock at or below the reorder point) and `active`. GET `/summary` adds `inventory.belowReorderPoint`, `inventory.toReorder` (the parts that need ordering) and `inventory.stockValue`.

## Purchase orders and receiving

Purchase orders (inventory:read / inventory:write) record what was ordered from a supplier and receive it into stock. POST `/purchase-orders` drafts one: `supplier` (1-120), optional `supplierReference` (up to 64), `supplierEmail`, `expectedAt`, `note` (up to 1000) and 1-200 `lines` of `{partId, quantity, unitCost}`, each part once; `unitCost` defaults to the part's current average cost. Deactivated parts return 409 PART_INACTIVE. Each order gets the account's next number (`PO-000001`, `PO-000002`, ...); numbers are never reused. Orders report `lineCount`, `totalCost` and `receivedCost`; GET `/purchase-orders/{id}` and every write also return the `lines` with `receivedQuantity` and `outstandingQuantity`. GET `/purchase-orders` lists newest first and filters by `status` (`open` is draft, ordered or partly received), `search` (supplier name or reference, or an order number) and `partId`; a page totals only its own orders' lines, so it costs the same however long the order history. An account keeps up to 200 open orders (409 OPEN_ORDER_LIMIT) and 10,000 in all (409 STORAGE_LIMIT).

PATCH `/purchase-orders/{id}` requires `version` (409 VERSION_CONFLICT). While the order is a draft it can change `supplier`, `supplierReference`, `supplierEmail`, `expectedAt`, `note` and `lines` (which replace every line); afterwards edits return 409 ORDER_NOT_DRAFT. `status: "ordered"` places a draft and sets `orderedAt`; its quantities then count as on order. Drafts are not on order, so placing re-checks each part: when its stock is at or below the reorder point but another placed order already lifts stock plus on order above it, the order would buy the same need twice and returns 409 ALREADY_ON_ORDER naming that order. Remove the line, or cancel the other order first (to replace a late delivery, for example). `status: "cancelled"` closes a draft, ordered or partly received order and sets `closedAt`: stock already received stays, and only the outstanding remainder is closed. Other moves return 409 INVALID_TRANSITION. Placing an order whose part was deactivated after drafting returns 409 PART_INACTIVE.

POST `/purchase-orders/{id}/receipts` takes `lines` (`[{lineId, quantity}]`, each line once), optional `note` and the order's `version`. Each receipt moves the version on, so a retried request (a double click, or a client resending after a timeout) returns 409 VERSION_CONFLICT instead of posting the delivery twice; reload the order to see what was received. In one transaction each line is posted to the part's stock ledger as a `receive` movement at the line's unit cost, through the same path as a manual receipt, so the moving average cost and running balance follow the same rules; the ledger note is the order number plus the receipt note. Receipts are dated when they are posted, like manual receipts, so the ledger stays in order. Receiving more than is outstanding returns 409 OVER_RECEIPT and posts nothing, as do drafts (409 ORDER_NOT_PLACED) and received or cancelled orders (409 ORDER_CLOSED). The order becomes `partially_received`, or `received` with `closedAt` set to the time of the completing receipt, which is also the date of its ledger movements. Decimal receipts that add up to the ordered quantity, give or take floating-point rounding, complete the line.

POST `/purchase-orders/from-reorder` with `supplier` drafts one order with a line for every part whose `reorderNeeded` is true, at its `suggestedOrderQuantity` and current average cost, ordered by part name. Give `partIds` (up to 200, each once) to consider only those parts; unknown parts return 404. Parts already listed on an open draft are left out, so two planners drafting from the same suggestions do not order one need twice: the response is the new order plus `skipped`, each `{partId, sku, purchaseOrderId, purchaseOrderNumber}` naming the draft that lists the part. Nothing to order returns 409 NOTHING_TO_ORDER; when every part that needs ordering is already on a draft, 409 ALREADY_DRAFTED names the drafts. More than 200 parts left to order return 409 LINE_LIMIT. Suggested lines meet the same limits as lines entered by hand.

Changes are audited as `purchase_order.created` (with `source`: `manual` or `reorder`), `purchase_order.updated`, `purchase_order.ordered`, `purchase_order.received` (once per receipt) and `purchase_order.cancelled`, and each received line also as `part.receive`.

## Spare-parts stock optimisation

GET `/inventory/optimisation` (inventory:read) recommends a reorder point and order quantity for every active part from its demand in the stock ledger, instead of settings typed in by hand. Parameters, all optional: `period` (`week` or `month`, default `month`; a month is a twelfth of a 365.25-day year, 30.4375 days, so every period has the same length), `periods` (whole periods ending at `until`: 6-156 weeks or 6-36 months, default 52 weeks or 12 months), `until` (default now, at most five minutes ahead), `leadTimeDays` (1-365, default 14), `serviceLevel` (0.8-0.999, default 0.95), `orderingCost` (the cost of placing one order, above 0 up to 1,000,000, default 50, in the currency of unit costs) and `holdingRate` (the yearly cost of holding a part as a fraction of its unit cost, 0.01-1, default 0.25). Nothing is stored: the parameters are echoed in `parameters`.

Demand is what work orders used: a work order's issues of a part less its returns within the window, dated by its first issue, so a return never makes demand negative or moves it to another period, and returns of parts issued before the window drop out with their issues. Count adjustments and receipts are not demand. A part's history covers the whole periods since it was created, so the months before a new part existed do not count as months without demand; `demand.values` lists its demand per period, oldest first, with the `mean`, sample `standardDeviation`, `coefficientOfVariation`, `annual` demand and `annualUsageValue` (the value issued at the ledger's costs, annualised).

Parts are ranked by annual usage value (`rank`). `abc` is A while the parts ranked above hold less than 80% of the total, B while they hold less than 95% and C after that, so the most valuable part is always A and parts without usage are C. `xyz` classes demand per period by coefficient of variation: X up to 0.5, Y up to 1, Z above; it is null without a recommendation. Both depend on the period chosen: weekly demand varies more than monthly.

The policy is the one the reorder rule already runs: an order is due when stock plus what is on order is at or below the reorder point. The recommended `reorderPoint` covers the mean demand over the lead time plus safety stock for the cycle service level, the probability that a replenishment cycle ends without a stock-out. Lead-time demand scales the mean and variance per period by the lead time in periods (`leadTimeDemand`). It is normal, giving μ + zσ rounded up to whole units (or to the thousandth for parts issued in fractions), or Poisson for slow movers counted in whole units, with a mean lead-time demand below 10, giving the smallest count that reaches the service level. Demand drawn several units at a time varies more than Poisson allows; when Fisher's index-of-dispersion test rejects Poisson at 5%, the normal model with the observed variability is used instead. A reorder point of 0 switches reordering off, so a recommendation is at least one unit. `safetyStock` is the reorder point less the mean lead-time demand. `reorderQuantity` is the economic order quantity √(2DS/H) for annual demand D, ordering cost S and holding cost H = `holdingRate` × unit cost, rounded to whole units or thousandths; it is null for a part without a unit cost. Settings are capped at 1e9. `current.serviceLevel` rates the current reorder point under the same model (null when it is 0), and `recommended.reorderNeeded` and `suggestedOrderQuantity` show what the reorder rule would do with both recommended settings, net of open purchase orders. `changes` is true when applying would change a setting.

A part with fewer than 6 whole periods of history has `status` `short-history`, and one without demand in the periods analysed `no-demand`; neither gets a recommendation, `note` says why, and their settings are left alone (an insurance spare may never be used). `items` are paged with `limit` and `offset` and can be filtered by `abc`, `xyz` and `changed`; `summary` covers every active part: counts by status, the parts whose settings would change, the annual usage value and parts per ABC class, the ABC-XYZ `matrix` and how many parts need ordering now and would with every recommendation applied. The analysis reads at most the account's 5,000 parts and 200,000 ledger movements, about half a second at those limits, so each API token or signed-in person can run 20 analyses a minute; more answer 429 RATE_LIMITED with Retry-After (applying is not counted). A window ending more than five minutes ahead is 400 INVALID_DATE_RANGE; more than 156 weeks or 36 months is 400 VALIDATION_ERROR.

POST `/inventory/optimisation/apply` (inventory:write) writes reviewed recommendations: `{ "parameters": <the report's parameters>, "parts": [{ "partId", "version" }], "settings": ["reorderPoint", "reorderQuantity"] }`, with 1-200 parts, each once, at the `version` the analysis read, and `settings` (default both) choosing what to write. Each recommendation is worked out again from the parameters, never taken from the request, in one transaction, all or nothing. A part's version moves with every stock movement and every change to its settings, so at the version the analysis read it has the same history and the same recommendation; a part that changed is 409 VERSION_CONFLICT naming it, one without a recommendation 409 NO_RECOMMENDATION with the reason, and a deactivated one 409 PART_INACTIVE. A part without a unit cost keeps its reorder quantity. The response lists the `changed` parts with their `previous` settings and the part as it now is, the `unchanged` parts that already had their recommendation (nothing is written for them, so applying twice changes nothing), and `reorderNeeded`, the changed parts that now need ordering: they are announced as `part.reorder_needed` when they did not need ordering before, and the next POST `/purchase-orders/from-reorder` orders them in whole new reorder quantities. Each change is audited as `part.updated` with `source` `optimisation`, and the apply as `inventory.optimisation_applied` with the counts and parameters.

## Parts, labor and maintenance cost

POST `/work-orders/{id}/parts` (inventory:write) books `quantity` of an owned part to an owned work order. `kind: "issue"` (default) takes stock at the part's current average cost and fails with 409 INSUFFICIENT_STOCK when stock is short or PART_INACTIVE for deactivated parts. `kind: "return"` puts unused stock back, valued at the average cost issued to that order, and cannot exceed the net quantity booked to it (409 RETURN_EXCEEDS_ISSUED). Both appear in the part's ledger with the work order ID.

POST `/work-orders/{id}/labor` (work-orders:write) records `technician`, `hours` (above 0, up to 24), `hourlyRate` (default 0), `performedAt` (default now; at most five minutes ahead) and `note`. DELETE `/work-orders/{id}/labor/{entryId}` removes an entry. Cancelled work orders refuse parts and labor with 409 ORDER_CANCELLED. These calls and GET `/work-orders/{id}/costs` (work-orders:read) return the order's net parts by part, its labor entries and `totals` (`partsCost`, `laborHours`, `laborCost`, `totalCost`).

GET `/maintenance-costs` (work-orders:read) totals parts booked (issues net of returns, by movement time) and labor performed (by `performedAt`) in a window (default the 90 days before now, up to 366 days), optionally for one owned asset. `byAsset` lists up to 50 assets, highest cost first, with work not linked to an asset as "No specific asset"; `byType` groups by maintenance type, with unclassified orders as `unclassified`. Costs are the recorded unit costs and hourly rates, not accounting valuations.

## Maintenance KPI scorecard

GET `/reports/scorecard` returns the standard maintenance KPIs for one period and the period before it, so a manager can review them on one page. `period` is `month` (default) or `quarter`, UTC calendar months and quarters; `at` is any instant in the period to report (default now). A period that has not started answers 400 INVALID_PERIOD. A finished period is compared with the whole period before it. A period still running is reported up to now (`current.partial` true) and compared with the same elapsed span at the start of the previous period, so totals such as cost compare like with like. `current` and `previous` give each window's `label`, `since`, `until` (inclusive) and `periodEnd`. Nothing is stored. At the account limits a scorecard reads up to 200,000 labor entries and ledger movements in about 1.5 seconds, so each API token or signed-in person can open 20 a minute; more answer 429 RATE_LIMITED with Retry-After.

The operation takes work-orders:read; integration tokens also need inventory:read and production:read, because the scorecard reads the stock ledger and production runs (403 INSUFFICIENT_SCOPE names the missing scope, and OpenAPI lists them as `x-additional-scopes`). Every workspace role may read it.

Each of the 14 entries in `metrics` has a `key`, `name`, `group` (`work`, `reliability`, `cost`, `stores`), `unit`, the standard metric it follows as `reference` (SMRP where one exists), its `definition`, `value`, `previous`, `change` (value minus previous), `trend` (`up`, `down` or `flat`, flat within 1% of the previous value), `improving`, `status` and `facts`, the figures behind the value for both periods. `note` says why a value or status is missing. `target` is the documented band: `good` and the wider `watch` range (`min`/`max`, null for open), applied to the value, with `measure: "change"` to the percentage change from the previous period, or with `measure: "targets"` to the percentage of the work measured that met its priority's service-level target; `better` is `higher`, `lower` or `within`, the direction of the value. A measure in `good` is `on-target`, in `watch` is `watch`, otherwise `off-target`; `no-data` when there is no value, no previous value for a band on the change, or no work with a target for a band on targets. `improving` is null when flat, not comparable, or for bands on the change whose direction is not better in itself (cost, inventory value). `summary` counts the statuses.

| Key                | Definition                                                                                                                                                                                                                                                                                            | Target band                                                           |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| plannedWork        | SMRP planned work: labor hours booked in the period on planned work, as a percentage of all labor hours. Planned: preventive, inspection, from a schedule or meter plan, or carrying an estimate (`estimatedHours`) and scheduled (`scheduledWeek`) for the week its work began in or an earlier one. | 85% or more; watch from 70%                                           |
| reactiveWork       | SMRP reactive work: labor hours on corrective and unclassified work that broke into the weekly schedule, having no scheduled week, or a later one, when its work began, as a percentage of all labor hours. Hours on scheduled work without an estimate count in the total only.                      | 10% or less; watch to 20%                                             |
| pmCompliance       | SMRP PM compliance: preventive and inspection orders due in the period (not cancelled) completed on time, judged now. On time is up to 10% of the schedule interval after the due date, or by the due date without a schedule. Open orders still within that allowance are left out.                  | 90% or more; watch from 80%                                           |
| scheduleCompliance | SMRP schedule compliance (work orders): orders (not cancelled) whose `scheduledWeek` begins in the period, completed by the end of that week, judged now; an open order counts as missed once its week has ended and is left out until then.                                                          | 90% or more; watch from 80%                                           |
| backlogWeeks       | SMRP backlog in crew-weeks: estimated hours of the orders open or in progress at the end of the period divided by the weekly hours of the active technicians.                                                                                                                                         | 2 to 4 weeks; watch 1 to 6                                            |
| backlogAge         | Mean age in days of those open orders.                                                                                                                                                                                                                                                                | 28 days or less; watch to 56                                          |
| responseTime       | Mean hours from corrective and unclassified orders being opened to their first start, for orders first started in the period: the service-level response clock, which keeps the first start when work is reopened.                                                                                    | 90% or more of those with a response target within it; watch from 80% |
| mttr               | SMRP MTTR, as `corrective.mttrHours` of GET `/reliability` for the same window.                                                                                                                                                                                                                       | At most 5% above the previous period; watch to 20%                    |
| mtbf               | SMRP MTBF, as `corrective.mtbfHours` of GET `/reliability` for the same window.                                                                                                                                                                                                                       | At most 5% below the previous period; watch to 20%                    |
| oee                | OEE of production runs started in the period, combined as in GET `/oee`.                                                                                                                                                                                                                              | 85% or more; watch from 60%                                           |
| maintenanceCost    | Parts booked (issues net of returns) and labor performed in the period, as GET `/maintenance-costs` totals them.                                                                                                                                                                                      | Within 10% of the previous period; watch within 25%                   |
| inventoryValue     | Stock on hand at the end of the period, valued at each part's current average cost.                                                                                                                                                                                                                   | Within 10% of the previous period; watch within 25%                   |
| inventoryTurns     | SMRP stores inventory turns: value issued to work orders (net of returns) in the period at a yearly rate, divided by the mean of the stock value at its start and end.                                                                                                                                | 2 a year or more; watch from 1                                        |
| stockOuts          | Stocked parts (active, with a reorder point) that had nothing on hand at any time in the period, as a percentage of stocked parts.                                                                                                                                                                    | 2% or less; watch to 5%                                               |

`costs` breaks the maintenance cost down for both periods: `byType` by maintenance type and `byAsset` for the ten assets (or work on no asset) with the highest cost in the period, with `assets` counting all of them.

Bands for planned and reactive work, compliance, turns and stock-outs are commonly cited best-practice levels, and the OEE band is the TPM world-class level; repair time, failure interval, cost and stock value have no level that suits every plant, so their bands judge the change. Response time is judged against each priority's own response target, set under [service-level targets](#service-level-targets): nine in ten responses within it is on target. They are reference points, not pass or fail limits.

Planned work, reactive work, schedule compliance and the backlog read the scheduling a work order carries (`estimatedHours` and `scheduledWeek`) and the crew of [technicians](#crafts-and-technicians), and response time the order's service-level response clock, so they measure what was planned and scheduled rather than infer it. Work began at the earlier of its first start, which reopening does not erase, and its first labor booked. A workspace that does not schedule its work by week sees all of its corrective work as reactive and no schedule compliance; without technicians there is no crew to measure the backlog against, and without response targets response time has a value but no status. The figures rest on records as they are now:

- An order's estimate and scheduled week are the ones it carries now, and the crew is the technicians active now with their current weekly hours, for past periods too.
- Meter-based PMs have no due date and are left out of PM compliance. Stock-outs come from the ledger (a bin that reached zero), as refused issues are not recorded, and use each part's current reorder point and active flag. A past backlog counts a reopened order as open since it was raised, and a cancelled one until its last change.

## Work-order checklists

Work orders carry an ordered checklist of up to 50 steps, each with a `description` (1-200), a `required` flag (default true), `done`, `doneAt` and a `note`. GET `/work-orders/{id}/checklist` (work-orders:read) lists it with `total`, `done` and `requiredOpen`; every work order response includes the same counts as `checklist`. POST appends a step, PATCH `/work-orders/{id}/checklist/{itemId}` ticks or unticks it (`done`) or sets its `note`, and DELETE removes it (work-orders:write). Ticking an already-done step keeps its original `doneAt`. Steps can change only while the order is open or in progress (409 ORDER_CLOSED). Completing a work order with required steps not done returns 409 CHECKLIST_INCOMPLETE, naming how many remain.

Maintenance schedules accept a `checklist` template (`[{description, required}]`, up to 50). It is copied into every work order the schedule generates; editing the template later does not change orders already generated.

## Asset hierarchy

Assets can be nested up to six levels (for example site, area, line, cell, machine, component). Send `parentId` when creating an asset, or PATCH `/assets/{id}` with `parentId` to move it and everything below it; `null` moves it to the top level. A parent the account does not own returns 404. Placing an asset under itself or one of its descendants returns 409 ASSET_CYCLE, and a move that would push any asset below the sixth level returns 409 HIERARCHY_TOO_DEEP. Moves are audited as `asset.updated` with `moved: true`.

GET `/assets?parentId={id}` lists direct children. GET `/assets/{id}/hierarchy` (assets:read) returns the `asset`, its `ancestors` from the top of the tree down to the parent, every `descendant` with its `depth` below the asset, and `totals` with the subtree's asset count and counts by status. GET `/work-orders?assetId={id}&includeDescendants=true` lists work orders for the asset and everything below it, so a line's backlog includes its machines. Asset-bound tokens can still read their own asset (including its `parentId`) but receive 403 ASSET_BOUND_TOKEN from the hierarchy endpoint and the `parentId` filter, which would reveal other assets.

## Asset health index

GET `/assets/{id}/health` scores one asset from 0 (act now) to 100 (nothing calls for attention), the number a maintenance manager scans first. It returns the `asset`, `asOf`, the `score`, its `band` (good from 80, watch from 60, poor from 40, critical below), `cappedBy`, every component and the `trend` against the same calculation at `comparedWith`, 30 days earlier: `{previousScore, change, direction}`, where changes under 5 points are steady, or null for an asset registered since. GET `/assets/health` ranks every asset in service (retired assets are left out), lowest score first and then by name, with each asset's score, band, trend and `mainDriver` (the component costing the most points, or the alerts when the index is capped; null at 100). Each `asset` carries its `criticality`, so the ranking shows how much a failure would matter beside how the asset is doing; criticality never changes the score or the order. It filters by `equipmentType` (exact) and `parentId` (every asset below it at any depth, not the asset itself; 404 when missing or foreign), pages with `limit` and `offset`, and counts every ranked asset per band in `bands`. Nothing is stored.

Each component scores 0-100 and reports its `value`, nominal `weight`, `effectiveWeight`, `contribution` (value x effectiveWeight / 100) and a one-line `driver`:

| Component    | Weight | Score                                                                                                                                                                                                                                                                                                                      |
| ------------ | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alerts`     | 25     | 100 less 50 per active critical and 20 per active warning alert; acknowledged alerts cost half                                                                                                                                                                                                                             |
| `anomalies`  | 15     | The newest 5,000 samples of the last 7 days, each metric with at least 24 readings screened against its own baseline as `/telemetry/anomalies` does (robust score above 3.5); 0 when 10% of the worst metric's readings are unusual                                                                                        |
| `failures`   | 20     | Failures traced from completed work over 365 days as Weibull traces them: 100 less 15 per failure a year of service (service counted as at least 90 days, at most 70 points) and up to 30 more for a failure reported today, fading over 90 days                                                                           |
| `preventive` | 15     | The share of preventive and inspection orders due in the last 90 days completed by their due date, less 15 per order now overdue                                                                                                                                                                                           |
| `backlog`    | 15     | 100 less up to 25 per open order, in proportion to its age up to 30 days, 20 more per open order past a [service-level target](#service-level-targets) (its response was due and came late or not yet, or its resolution is due) and 10 per open order still open after its [scheduled week](#weekly-maintenance-schedule) |
| `freshness`  | 10     | 100 for a reading within the hour, falling to 0 at 24 hours                                                                                                                                                                                                                                                                |

A component without data (no screenable readings, no preventive work due or overdue, an asset that is not active or never reported, for freshness) has `applies: false` and a null value, and its weight is shared among the others in proportion, so missing instrumentation neither helps nor hurts. An unacknowledged critical alert caps the index at 59 and says so in `cappedBy`. The earlier instant is replayed from timestamps: alerts by when they opened, were acknowledged and resolved, work orders by when they were created and completed, with their service-level due times and scheduled weeks as stored (a breach is replayed from the due time, not from when it was recorded); a cancelled order counts as open until its last update, since cancellation is not timestamped, and the asset's current status applies at both instants.

Access is assets:read, and an integration token also needs alerts:read, telemetry:read and work-orders:read: the score and its drivers summarize those records, so a token missing any receives 403 INSUFFICIENT_SCOPE naming them. Every workspace role holds all four. A token bound to an asset may hold them too and read that asset's health, but it reaches only its own asset's paths: other assets and the fleet ranking answer 404, and the alert and work-order reads open no list. Telemetry is read newest first, at most 5,000 samples per asset and window, as many as `/telemetry/anomalies` reads, and at most 128 metrics per asset, the first met reading back from the newest sample. An older sample that would add a further metric ends the screen, so a sensor that keeps naming new readings is judged on its newest ones and cannot make the index read further. The ranking reads alerts, work orders and last readings in a fixed number of batched queries whatever the number of assets (at most 1,000 per account), bounded by the windows above and the account's work-order and alert limits, and telemetry with one statement per asset that stops at the sample limit. Each person and each token can read 20 health indexes a minute, of one asset or the ranking alike; beyond that the answer is 429 RATE_LIMITED with Retry-After.

## CSV imports

POST `/imports/assets` (assets:write) and POST `/imports/parts` (inventory:write) register assets or spare parts from a spreadsheet. The JSON body is `{ "csv": "...", "dryRun": true, "planHash": "..." }`. `csv` is RFC 4180 text of up to 500,000 characters: a header row naming the columns, then at most 1,000 rows. Quoted cells may hold commas, line breaks and quotes written twice (`""`); a UTF-8 byte-order mark and CRLF or LF line breaks are accepted, and rows whose cells are all empty are skipped. Header names ignore case, spaces, hyphens and underscores (`Unit cost` is `unit_cost`) and columns may come in any order; an unknown or repeated column is an issue, never ignored. A header that is one cell holding tabs or semicolons (cells copied straight from a spreadsheet, or Excel's semicolon-separated "CSV" in regions with a decimal comma) is reported as such: save the sheet as comma-separated CSV. GET `/imports/assets/template` and GET `/imports/parts/template` (same scopes) download the header row as a UTF-8 CSV file.

| Import | Columns                                                                                                            | A row matches                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Assets | `name` (required), `equipment_type`, `location`, `status`, `parent`                                                | The asset at its path: `parent`, such as `Plant / Line 1`, then `name`, compared without case |
| Parts  | `sku` (required), `name`, `unit`, `unit_cost`, `initial_quantity`, `reorder_point`, `reorder_quantity`, `location` | The part with that SKU, compared without case like the unique SKUs themselves                 |

A row that matches updates the record; one that does not creates it. Blank cells keep the stored value of a record being updated and take the default of POST `/assets` or POST `/parts` for a new one, so an import never clears a field. Values meet the same limits as those endpoints; statuses ignore case. Numbers are plain decimals of up to 32 characters such as `12.5`, `.75` or `1E+06`: `1,5` or `$3` are reported, not guessed at, and longer cells are reported without being read.

- Assets: the path identifies an asset, so an import never moves one and cannot form a cycle. A parent must already exist or be created by another row, in any order, and parents are created before their children. Paths have at most six levels, and names in an import cannot contain `/`. Two stored assets with the same name under the same parent make a row at that path an issue until one is renamed. New assets count toward the 1,000-asset limit.
- Parts: `initial_quantity` is received into the stock ledger as the opening balance of a new part at its `unit_cost`, exactly like `initialQuantity` on POST `/parts`. The stock of a stored part never changes through an import (record a count adjustment instead), so `initial_quantity` is ignored for it and importing the same file twice changes nothing. A changed `unit_cost` revalues the part, as PATCH does. New parts count toward the 5,000-part limit and opening balances toward the 200,000-movement ledger limit.

`dryRun` defaults to true, which only reports what the import would do: `{kind, dryRun, applied, summary, rows, issues, planHash}`. `summary` counts `rows`, `create`, `update`, `unchanged`, `invalid` and `issues`. `rows` gives each data row's `row` number as a spreadsheet numbers it (the header is row 1), its `key` (the path or SKU as written), its `action` and, for an update, the columns it `changes`. `issues` lists the first 500 problems as `{row, field, message}`; `field` is the column, or null for the whole row, and `row` is null for the whole file. A file that cannot be parsed, has more than 1,000 rows or an unreadable header has no rows, only that issue. `planHash` identifies the writes and the versions of the records they update, and is null while there are issues.

With `dryRun: false` the import plans again inside one transaction and writes everything or nothing. Any issue answers 400 IMPORT_INVALID with `error.issues`. Send the `planHash` of the dry run that was reviewed: if the import would now write something else (a record a row updates was edited, or a matching record was added, since the preview), it answers 409 PLAN_CHANGED and writes nothing, and a new dry run shows the difference. Without `planHash` the import applies whatever the file means at that moment. The response is the report with `applied: true`. Records are audited as `asset.created`, `asset.updated`, `part.created` or `part.updated` with `source: "import"`, opening balances as `part.receive`, and each import that writes as `import.applied` with its counts. An import holds the database's write lock while it runs, so each API token or signed-in person can apply 30 imports an hour, refused ones included, and the workspace 120 from every caller together, since every import lands in its records and audit chain. Dry runs have a separate budget of 120 an hour per token or person. More answer 429 RATE_LIMITED with Retry-After.

## Webhooks

Webhooks post JSON to an HTTPS endpoint when subscribed events happen. They are managed with a browser session only (API tokens receive 403 SESSION_REQUIRED) because they send account data off-site. Creating a webhook, changing its `url` and replacing its secret require the current password; the `whsec_` signing secret is returned only by create and `rotate-secret`. An account can have 10 webhooks.

Events: `alert.opened`, `alert.reopened` (a new breach after recovery, or an operator returning an acknowledged alert to open), `alert.acknowledged`, `alert.resolved`, `work_order.created`, `work_order.assigned` (an order was given to a technician, when it was created or later; each reassignment sends it again, unassigning does not), `work_order.completed`, `work_order.sla_breached` (a response or resolution target was missed; sent once per target, with `breach`, the `target` and its `dueAt`, beside the order), `part.reorder_needed` (a part started needing an order: an issue or count, or a cancelled order, brought its stock plus what is on order to or below the reorder point, or an applied stock optimisation raised the reorder point to or above it; receipts never announce it, and staying in need does not repeat it) `purchase_order.received` (a receipt was posted, partial or final) and `work_request.created` (someone reported a problem for triage; accepting it later sends `work_order.created`). Each request body is `{ "id", "event", "createdAt", "data" }` where `data` holds the `alert`, `workOrder`, `part`, `purchaseOrder` (with its lines) or `workRequest` in its API shape at the moment of the event. Deliveries are queued in the same database transaction as the change, so a rejected change sends nothing.

Headers: `X-FactoryMind-Event`, `X-FactoryMind-Delivery` (the delivery ID, also `id` in the body; use it to deduplicate) and `X-FactoryMind-Signature: t=<unix seconds>,v1=<hex>`, where `v1` is HMAC-SHA256 of `<t>.<raw body>` keyed with the signing secret. Verify the raw bytes before parsing and reject old timestamps:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';
function verify(secret, header, rawBody, toleranceSeconds = 300) {
  const parts = Object.fromEntries(
    header.split(',').map((part) => part.split('='))
  );
  const expected = createHmac('sha256', secret)
    .update(`${parts.t}.${rawBody}`)
    .digest();
  const given = Buffer.from(parts.v1 ?? '', 'hex');
  return (
    Math.abs(Date.now() / 1000 - Number(parts.t)) <= toleranceSeconds &&
    given.length === expected.length &&
    timingSafeEqual(given, expected)
  );
}
```

Any 2xx response is a success; redirects are not followed. Each attempt has one 10-second deadline covering name resolution, connecting and the response status line. Otherwise the delivery is retried after 1 minute, 5 minutes, 30 minutes, 2 hours and 6 hours (six attempts), then marked `failed`. Five consecutive failed deliveries disable the webhook (audited as `webhook.disabled`); disabling fails its queued deliveries, and enabling it again resets the count. At most 500 deliveries queue per webhook; later events are recorded as failed. POST `/test` sends a `webhook.test` event immediately (10 per 10 minutes), and `redeliver` queues a finished delivery again under a new ID (30 per 10 minutes). Finished deliveries are pruned with other history by `npm run db:prune`.

Targets must be public: URLs need `https://`, port 443 or 1024 and above, no credentials, and no IP literal or host name for loopback, private, link-local, shared, documentation, multicast or reserved ranges (including cloud metadata addresses and `.local`/`.internal` names). Every address a host resolves to is checked again at each attempt and the connection uses that vetted address, so DNS changes cannot redirect deliveries into the server's network. Delivery runs inside the application process in batches of 20 that take at most two deliveries per webhook, so one slow receiver cannot hold up the others. It starts after each queued event, resumes pending work when the server starts, and wakes for retries and when a service-level clock falls due, recording breaches before it delivers. Run one application instance per database so deliveries are not attempted twice.

## Two-factor authentication and sessions

Accounts can require a time-based one-time password (RFC 6238: SHA-1, six digits, 30-second steps) at sign-in. POST `/auth/mfa/setup` with the current password returns a base32 `secret` and an `otpauthUrl` for an authenticator app; POST `/auth/mfa/enable` with a current `code` turns it on, returns ten single-use recovery codes once, and signs out every other session of the account because they were created without the second factor. Codes are accepted for the current step and one step either side, and each step only once, so an intercepted code cannot be replayed. Recovery codes are stored as hashes and may be typed in any case, with or without the hyphen.

With two-factor authentication on, POST `/auth/login` without `code` returns 401 MFA_REQUIRED only after the password is verified, and a wrong or reused code returns 401 INVALID_MFA_CODE. If the server cannot open the stored seed because its encryption key is missing, authenticator codes return 503 MFA_UNAVAILABLE and recovery codes keep working. Password changes, API token creation, and creating, retargeting or re-keying a webhook also need `code`, so a stolen session plus password cannot mint a long-lived credential. `/auth/mfa/disable` and `/auth/mfa/recovery-codes` need both the password and a code. Every path that accepts a code (sign-in, password change, tokens, webhooks and the two-factor settings) shares one budget of 10 code attempts per 15 minutes per account; sign-in also keeps its per-email and global limits. Events are audited as `mfa.setup_started`, `mfa.enabled`, `mfa.disabled`, `mfa.recovery_codes_replaced` and `mfa.recovery_code_used`, and `session.created` records which factor was used.

GET `/auth/sessions` lists the caller's unexpired sessions with creation, expiry, last activity (updated at most every five minutes) and the browser's user agent (first 200 characters), marking the `current` one. DELETE `/auth/sessions/{id}` signs one out; revoking the current session also clears its cookie. API tokens are not sessions and are managed separately.

## Shared workspaces and roles

Every account owns a workspace: the assets, work orders, telemetry, reports and other records keyed to it. The owner can add other accounts as members with a role, and each browser session chooses which workspace it acts in with POST `/account/memberships/active`. Requests in a shared workspace read and write the owner's records; the audit log records the member who acted as `actorId` and `actorName` (null when the owner acted). GET `/auth/me` returns the session's `workspace` (`ownerId`, `ownerName`, `role`).

| Role       | Can do                                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| viewer     | Read assets, telemetry, reports, work orders, alerts, production, inventory and totals; calculate plans; report problems as work requests  |
| technician | Viewer, plus record telemetry, update work orders and checklists, accept or decline work requests, book parts and labor, record production |
| planner    | Technician, plus manage assets, crafts, technicians, SLA targets, alert rules and reports, and read the audit log                          |
| admin      | Everything a token scope allows, plus invite and manage planners, technicians and viewers                                                  |
| owner      | Everything, including admins, team settings, account export, webhooks and two-factor requirements                                          |

Each scoped operation in `docs/openapi.json` lists the roles that may call it in `x-workspace-roles`, and session-only operations state `x-workspace-access`: `personal` (always acts on the signed-in person: sign-in, password, two-factor, sessions, API tokens and memberships), `member`, `admin` or `owner`. A forbidden call returns 403 ROLE_FORBIDDEN. API tokens always act on their creator's own workspace.

Owners and admins create single-use invitation codes (`fmi_`, shown once, stored as hashes, valid 1-14 days) with POST `/account/team/invitations`; the invited account joins with POST `/account/memberships/accept`. Admins cannot grant, change or remove admin access. Pending invitations lapse when their creator is removed or loses admin rights, and a code is refused at acceptance unless its creator is still the owner or an admin. A workspace has at most 50 members and 20 pending invitations. Removing a member takes effect on their next request, which returns 403 WORKSPACE_ACCESS_REVOKED and returns the session to their own workspace rather than letting them write there unknowingly; members who leave return at once. With `requireMfa` set by the owner (PATCH `/account/team`), members without two-factor authentication receive 403 MFA_ENROLLMENT_REQUIRED in that workspace but can still reach their personal settings to enrol. Team changes are audited as `team.*` events. Members who can read the audit log see the workspace's operational history but not the owner's own account, session, two-factor, API-token and webhook events, nor any chain hash: GET `/audit/verify` gives them positions only and `audit.pruned` events leave out `anchorHash` (see the [audit stream](#audit-stream-for-security-monitoring) for why).

## Security posture

GET `/account/security-posture` reviews the active workspace for its owner and admins (browser session only: other roles receive 403 ROLE_FORBIDDEN and API tokens 403 SESSION_REQUIRED). It is computed from current records on each request and changes nothing. The response has `score` (0-100), `grade`, `checkedAt`, `findings` ranked by severity and then by `count` (largest first), and `passed`, the ids of the checks that found nothing. Each finding has a stable `id`, a `severity`, a `title`, a `detail` and a `remediation` that says who acts: the owner, the people named, or the server operator for server settings. The account page shows the report to owners and admins with a refresh button.

| Check id                     | Severity | Raised when                                                                                                                                        |
| ---------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `owner-mfa-off`              | high     | The workspace owner has no two-factor authentication                                                                                               |
| `members-mfa-off`            | medium   | Members have no two-factor authentication while the workspace does not require it                                                                  |
| `team-mfa-optional`          | medium   | The workspace has members and does not require two-factor authentication                                                                           |
| `tokens-unused`              | low      | Active API tokens were last used (or, never used, created) 30 or more days ago                                                                     |
| `tokens-broad`               | medium   | Active tokens not bound to an asset hold a `:write` scope other than `requests:write` (which only queues requests for review), or 6 or more scopes |
| `tokens-expiring`            | low      | Active tokens expire within 7 days                                                                                                                 |
| `webhooks-disabled`          | medium   | The dispatcher switched webhooks off after 5 consecutive failed deliveries (webhooks the owner disabled do not count)                              |
| `webhook-secrets-stale`      | low      | Webhooks have had no change, secret rotation included, for 180 days                                                                                |
| `webhook-secrets-unreadable` | high     | Signing secrets do not open with the configured encryption keys, so deliveries fail                                                                |
| `secrets-unencrypted`        | medium   | The owner's two-factor seeds or the webhook signing secrets are stored in plain text: no usable encryption key, or values from before it was set   |
| `invitations-stale`          | low      | Pending invitations were created more than 7 days ago                                                                                              |
| `invitations-admin`          | medium   | Pending invitations grant the admin role                                                                                                           |
| `owner-sessions-many`        | low      | The owner has 10 active sessions, the most an account keeps, so each new sign-in ends the oldest                                                   |
| `audit-unchained`            | low      | Audit events recorded before the 0.7 hash chain remain; pruning by retention removes them                                                          |

The score starts at 100 and each finding subtracts by severity: critical 40, high 20, medium 10 and low 3, with each severity's total capped at 80, 40, 30 and 10, so a pile of minor findings cannot outweigh one serious one. It never drops below 0. The grade is A from 90, B from 75, C from 60, D from 40 and F below. No current check is critical.

Rotation time is not stored apart from other changes, so `webhook-secrets-stale` measures from the webhook's last change: it never reports a recently rotated secret, but an edit without rotation postpones the finding. The audit check counts only events older than the account's first chained event and does not recompute hashes; use GET `/audit/verify` for that. Every other check reads rows bounded by the account limits (50 members, 20 active tokens, 10 webhooks, 20 pending invitations) or counts sessions through an index.

Findings carry counts and names, never secrets, token values, hashes or members' own security events. Members without two-factor authentication are named for owners and admins alike, as the team panel already shows them. The owner's API tokens and webhooks are named only for the owner; admins, who cannot see them elsewhere, get the counts. The owner's own sign-in security stays with the owner, as in the audit log, which withholds the owner's session and two-factor events from admins: `owner-mfa-off` and `owner-sessions-many` are run only for the owner (an admin's report has neither a finding nor a pass for them), and for admins `secrets-unencrypted` counts the webhook signing secrets but not the owner's two-factor seeds, enrolled or pending.

## Failure reporting and Pareto analysis

Work orders carry a failure report: `problemCode` (what failed), `causeCode` (why), `remedyCode` (what fixed it) and `downtimeMinutes` (production time lost, 0-527040). Codes come from the workspace catalogue at GET `/failure-codes`: a standard set modelled on ISO 14224 failure modes, causes and maintenance activities (for example `LEAK`, `WEAR`, `REPLACE`), plus codes the workspace adds with POST `/failure-codes` (scope `assets:write`, so owners, admins and planners; `kind`, `code` of 2-20 letters, digits, `-` or `_`, `label`; at most 300). Codes are matched case-insensitively and stored upper-case. An unknown or retired code returns 400 UNKNOWN_FAILURE_CODE. PATCH `/failure-codes/{id}` renames or retires a workspace code; retired codes remain on the work orders that used them. On PATCH `/work-orders/{id}`, omitting a field keeps it and `null` clears it.

GET `/reliability/pareto?by=problem|cause|remedy|asset` ranks failures in a window (default the last 90 days, at most 366), optionally for one `assetId` or for the assets of one criticality class (`riskClass`). A failure is a completed work order that is corrective or has a problem code, placed in the window by its completion time. Each row gives `failures`, `share` and `cumulativeShare` (percent of failures), `downtimeMinutes` and `cost` (parts net of returns plus labor booked to those orders); `key` is null for uncoded failures or orders without an asset. `vitalFew` is the number of leading rows that together reach 80% of failures, `totals.codedPercent` shows how many failures carry a problem code, and up to 25 rows are returned (`truncated` when more exist; at most 20,000 failures are counted).

## Weibull life analysis

GET `/reliability/weibull` (work-orders:read) fits a two-parameter Weibull distribution to the lives of one owned `assetId`, or of every asset of one `equipmentType` pooled as identical items. Give exactly one of the two: pooling across equipment types would mix unlike populations. Optional parameters are `problemCode` (one failure mode), `since`/`until` (default the 1096 days before now; up to 3653 days, ending no more than five minutes ahead), `preventiveCost` and `correctiveCost` (both or neither, each above 0 and at most 1e9) and `ages` (up to six comma-separated hours for survival percentages, default `168,720,2160,8760`).

Lives come from completed work orders in the window, by completion time. A failure is a completed order that is corrective or has a problem code, as in the Pareto; with `problemCode`, only failures with that code count and failures of other modes end lives as suspensions (competing risks). A completed preventive order ends a life as a suspension; inspections and unclassified orders without a problem code renew nothing. Every event renews the asset as good as new when its order completes. A life runs from the previous renewal, or from the later of the window start and the asset's registration, to when the failure was reported (`createdAt`) or the preventive work started (`startedAt`), so repair time is not counted as life. Like MTBF in `/reliability`, lives assume the asset runs throughout its time in service; they are not measured runtime. The time from the last renewal to `until` is a suspension unless the asset is retired, because retirement time is not recorded. An order reported while earlier work on the asset was unfinished, or before the window, has no life of its own and is counted in `data.excluded`. At most 20,000 orders are read, newest first; beyond that `data.truncated` is true and `window.since` moves to the oldest order read.

A fit needs at least 3 failures with distinct lives and a headline shape β between 0.1 and 20; otherwise `status` is `insufficient-data`, the fit fields and `interval` are null and `interpretation` says why. Real failure modes fall well inside that range. Failures after the same, or almost the same, time in service (one event logged as several failures, for example orders reported seconds apart) would give a shape far above 20 and are reported as having no spread of lives; lives spread over so many orders of magnitude that β would be below 0.1 point to mixed failure modes or mistyped dates. Two estimates are returned:

- `regression`: median-rank regression of ln t on ln(-ln(1 - F)) (X on Y), with Bernard's approximation F = (rank - 0.3) / (N + 0.4) and Johnson's adjusted ranks for suspensions; `rSquared` measures how straight the probability plot is.
- `likelihood`: maximum likelihood with right censoring, solving the shape's score equation by safeguarded Newton steps with the scale in closed form; null when the shape would fall outside 0.01-100.

`headline` is the likelihood fit from 10 failures and the regression fit below that: with few failures the likelihood estimate of the shape is biased high and overstates wear-out, while rank regression is the better small-sample estimator. When the likelihood fit has no solution from 10 failures, regression heads instead and `interpretation` says so. `derived` gives the MTTF (η·Γ(1 + 1/β)), the B10 life (the age by which 10% have failed) and `survival`, the percent surviving to each requested age from new. `pattern` is `infant-mortality` below β 0.95, `random` from 0.95 to 1.05 and `wear-out` above, and `interpretation` explains it in plain language, including a warning when R² is below 0.9. `plot.points` holds up to 200 failures at their median ranks, spread evenly over the range when there are more.

With both costs and a fit, `interval` minimises the long-run cost per hour of replacing at age T or at failure, C(T) = (Cp·R(T) + Cf·(1 - R(T))) / ∫₀ᵀ R(t) dt, by a logarithmic grid search refined by golden section, with Simpson's rule for the integral. It returns `hours`, `days`, `costRate`, `runToFailureCostRate` (Cf / MTTF) and `savingPercent`. An interval is recommended only for the `wear-out` pattern: with β at 1.05 or below the reading is random failure, which replacing on a schedule does not help, and no interval is offered however costly a failure is. No interval is recommended either, with a `reason`, when a failure costs no more than a planned replacement, when the saving is under 1%, or when the cheapest age is under one hour or at the bottom of the search range (1e-9·η), which happens only with extreme cost ratios and is no schedule anyone can keep. For a pooled equipment type the interval applies to each asset. The workspace panel offers to create a preventive schedule only for intervals of at least one day, since schedules repeat in whole days.

## Reliability growth

GET `/reliability/growth` (work-orders:read) asks whether failures are becoming rarer over the fleet's history, where the Weibull analysis asks how one life ends. It fits the Crow-AMSAA model, a non-homogeneous Poisson process with expected cumulative failures N(t) = λ·t^β, to the failures of one owned `assetId`, of every asset of one `equipmentType`, or with neither of the whole workspace. Optional parameters are `problemCode` (count only that failure mode), `since`/`until` (default the 3653 days before now, the longest window allowed, so the fit sees the whole recorded history; ending no more than five minutes ahead), `confidence` (`0.8`, `0.9`, `0.95` or `0.99`, default `0.9`) and `horizonDays` (1-366, default 30).

Failures and service are traced exactly as in the [Weibull analysis](#weibull-life-analysis), so over the same window the two report the same `failures`, `excluded` and `ordersRead`: a failure is a completed order that is corrective or has a problem code, an asset is out of service from when a failure is reported (or preventive work starts) until its order completes, and its service starts at the later of the window start and its registration and ends at `until` unless it is retired. The service hours of every asset in scope are summed on one operating-time axis, MIL-HDBK-189's equivalent single system: each failure is placed at the operating hours the fleet had accumulated when it was reported, and the axis ends at `data.operatingHours`. An asset joining the fleet therefore adds hours as well as failures and does not read as a trend. Time is measured from the start of that history, so a window that starts later describes growth since then. Like MTBF, service hours assume assets run throughout their time in service.

The fit is the time-terminated maximum-likelihood estimate (MIL-HDBK-189C, IEC 61164): β = n / Σ ln(T/tᵢ) and λ = n / T^β for n failures at operating hours tᵢ up to T. Given n, 2nβ/β̂ follows a χ² distribution with 2n degrees of freedom, which gives the exact interval `fit.betaLower`-`fit.betaUpper` at `confidence`. `fit.trend` is `improving` when the whole interval lies below 1, `deteriorating` when it lies above 1 and `steady` when it includes 1, so a β near 1 that the data cannot tell from 1 reads as steady. `goodnessOfFit` is Crow's Cramér-von Mises test: with the unbiased β̄ = (n - 1)/n·β̂, C² = 1/(12n) + Σ ((tᵢ/T)^β̄ - (2i - 1)/(2n))², compared with Crow's critical value for n failures at the significance 1 - `confidence` (interpolated between the table's rows, and its 100-failure row beyond). `rejected` means a single power law does not describe the history and the cumulative plot bends.

From 10 failures the history is also searched for a change point, a redesign or new maintenance regime that changed the rate at a moment: each failure with at least 5 failures on either side is tried as the end of a first power law over (0, τ], with a second over (τ, T] on the same axis. The best split is reported in `changePoint` only when twice the log-likelihood it gains over one power law exceeds both 16 and the BIC penalty 3·ln n, which single power laws of 10 to 1,000 failures pass about 1% of the time by chance, and only when the later segment, which sets the current rate and the projection, passes the Cramér-von Mises test itself (with its maximum-likelihood shape, at the same significance). A burst of failures at one moment, such as an outage logged on every asset at once, is therefore not split off and projected forward as a steep trend. It gives the operating hours of the change, the date of the failure it follows (`at`), and both `segments` with β, λ, an approximate interval for β (normal in ln β, from the observed information) and the trend. Equal failure times are never split.

`current.mtbfHours` is the instantaneous MTBF at the end of the history, 1 / (λβT^(β-1)), and `current.cumulativeMtbfHours` is T/n; with improving reliability the first is the larger. `projection.expectedFailures` is λ((T + h)^β - T^β) for the `projection.operatingHours` h that the `data.assetsInService` (assets in scope that are not retired) add in `horizonDays`. When there is a change point, both come from the later segment (`current.basis` is `latest-segment`). `interpretation` reads all of this in plain language. `plot.points` holds the cumulative failures against operating hours, at most 200 spread evenly over the range, for log-log axes, and `plot.curves` the fitted curves: the whole history, then the two segments, which meet at the change point.

At least 3 failures are needed; otherwise `status` is `insufficient-data`, the fit fields are null and `interpretation` says why. So is a shape outside the Weibull analysis's plausible 0.1-20: β above 20 means the failures crowd into the very end of the history (a burst, or one event recorded as several failures) and below 0.1 into its very start. At most 20,000 orders are read, newest first; beyond that `data.truncated` is true and `window.since` moves to the oldest order read. A missing or foreign `assetId` is 404, giving both `assetId` and `equipmentType` or an unknown parameter is 400 VALIDATION_ERROR, and a window out of range is 400 INVALID_DATE_RANGE.

## Usage-based maintenance

A meter plan services an asset every `interval` units of a counter it reports in telemetry, under the reading key `metric` (for example `run_hours`, `cycles` or `strokes`). POST `/meter-plans` takes `assetId`, `title`, `metric`, `interval` (at least 0.001), an optional `lead` (open the order that many units early; smaller than `interval`), `nextDue` (the counter value of the first service; by default the latest stored reading plus one interval), `maintenanceType` (`preventive` or `inspection`), `priority`, `description`, `active`, a `checklist` template and, optionally, the `craft` and `estimatedHours` each order starts with, under the same rules as for schedules. Plans are evaluated inside the telemetry transaction: when the newest reading reaches `nextDue - lead`, a work order opens with the plan's checklist, craft, estimate, `meterPlanId` and `meterDue`, and `nextDue` moves on by one interval.

A counter that jumps past several service points opens one order and skips the rest (audited as `meter_plan.points_skipped`). Readings older than the last one used never move the counter back. A counter that drops, as after a meter replacement or controller reset, keeps the distance that was left to the next service (`meter_plan.counter_reset`) and starts a new cycle, so service points the old counter already reached open orders again. Setting `nextDue` by PATCH starts a new cycle too. `usedPercent` shows how much of the current interval the last reading has used. Generation is skipped, never ingestion, when the account work-order limit is reached. PATCH `/meter-plans/{id}` changes the task, interval, lead, next service point, craft or estimate, or pauses and resumes the plan; the asset and metric are fixed, so create a new plan to track a different counter. An account can have 500 plans.

## Tamper-evident audit log

Each account's audit events form a hash chain. Every event stores a sequence number, the hash of the previous event and a SHA-256 hash over its own fields (sequence, account, event, resource, metadata, time, acting member) and that link, so changing, inserting or deleting an earlier event breaks every later link. GET `/audit/verify` (audit:read) recomputes the chain and returns `verified`, the number of events `checked`, the first broken link as `problem` (`missing`, `altered`, `relinked` or `unattested_anchor`, with its `seq`) and the `head` (newest `seq` and `hash`); for workspace members `anchor.hash` and `head.hash` are null. The server verifies in pages of 5000 events without blocking other requests, and allows each API token and each signed-in person 20 verifications an hour, and a workspace 80 from all of them together (429 RATE_LIMITED beyond either). `npm run db:verify-audit` does the same for every account from the command line, read-only, and exits unsuccessfully when any chain is broken. Account exports include each event's `seq` and `hash`.

Pruning removes only the oldest part of a chain, keeps the last removed link as the account's `anchor` and appends an `audit.pruned` event naming that anchor (`throughSeq`, `anchorHash`, `removed`, `cutoff`). Verification requires the newest `audit.pruned` event to match the anchor, so moving the anchor by hand to hide recent deletions reports `unattested_anchor` instead of passing as retention. Events recorded before 0.7 carry no hash and are counted as `unchainedEvents`. The chain lives in the same database: someone with write access can rebuild it from scratch, remove the newest events or append a forged `audit.pruned` event; compare `audit.pruned` events with your prune schedule. Record the `head` periodically somewhere they cannot reach (a ticket, a SIEM, a signed email); any later rewrite of earlier events will no longer reproduce it.

## Audit stream for security monitoring

GET `/audit/stream` (audit:read) returns the account's audit chain in sequence order from a cursor, so a SIEM collector can pull it incrementally and check its continuity itself. `after` is the last position already read (default 0, the start of the chain), `limit` the number of stored positions to read (1-1000, default 500) and `format` `json` (the default), `ndjson` or `cef`. JSON data is `{ items, next, head }`; NDJSON (`application/x-ndjson`) writes one item per line and CEF (`text/plain`) one line per item, and every format sends `next` as `X-Audit-Next` and `head` as `X-Audit-Head`. Ask for the next page with `after` set to `next`; when `next` equals `head` the collector has caught up and polls again later. Each API token and each signed-in person can read 30 pages a minute, apart from the API's per-request limits (429 RATE_LIMITED with Retry-After); malformed or unknown parameters are 400 VALIDATION_ERROR and are not counted.

An event carries `seq`, `id`, `accountId`, `event`, `resourceId`, `metadata`, `metadataJson`, `createdAt`, `actorId`, `actorName`, `prevHash` and `hash`. `metadataJson` is the metadata exactly as hashed: hash that text, since serialising `metadata` again (in another language, or after a SIEM reordered its keys) need not reproduce it. `actorName` is the member's current name and is not hashed. Positions the stream does not show are gaps, `{ seq, throughSeq, gap, hash }`: `pruned` covers the events retention pruning removed, up to the account's anchor, and its `hash` is the anchor's; `withheld` covers events the caller may not see. Items cover every position from `after + 1` to `next` exactly once, so a position skipped without a gap was deleted. Events recorded before the 0.7 chain have no position and are not streamed (GET `/audit/verify` counts them as `unchainedEvents`).

`hash` is the lowercase hex SHA-256 of `prevHash`, a line feed and the JSON array `[seq, accountId, event, resourceId, metadataJson, createdAt, actorId]` (JavaScript's `JSON.stringify`, without spaces); the first event's `prevHash` is `genesis`. A collector keeps the last position and hash it accepted and, for each item in order:

1. Checks that the item starts right after the last position. A later `seq` means the positions between were deleted (`missing`).
2. For an event, recomputes `hash` (`altered` when it differs) and checks that `prevHash` is the hash it kept (`relinked` when not), then keeps the new position and hash.
3. For a `pruned` gap, keeps its position and the anchor's `hash` and continues from there. It is expected only when the collector starts; later it means events were removed before the collector read them, by retention while the collector was stopped for longer than the retention window, or by someone hiding them. The `audit.pruned` event that later names this anchor as its `throughSeq` must give the gap's hash as its `anchorHash`.
4. Before each page, checks that `head` is not behind the position it kept: otherwise the newest events it already holds were removed (`truncated`).

Keep the collected events, or at least the position and hash reached, outside the server: a chain rebuilt or rewritten in the database no longer links to them. The [audit collector example](#audit-collector-example) walks through a page, and `scripts/audit-collector.mjs` makes these checks.

Workspace members whose role reads the audit log (planners and admins) get exactly the events GET `/audit` shows them. The owner's account, API-token, two-factor, session and webhook events become `withheld` gaps, `prevHash`, `hash` and a pruned gap's `hash` are null, and `audit.pruned` events leave out `anchorHash` (their `metadataJson` is then the metadata as shown, not the hashed text). GET `/audit` and GET `/audit/verify` withhold hashes from members in the same way. Every hash after a withheld event commits to it, and the fields of such an event (a name, a time to the millisecond, a few small values) are few enough to guess and test against the next hash, so a member who saw hashes could recover the owner's sign-in and two-factor history. A member's collector can check that every position is accounted for, by an event or a gap, but cannot check hashes; it learns where withheld events sit and how many there are, never what they were. Collectors that verify the chain use one of the owner's API tokens, which see every event: tokens always act for the account that created them.

CEF lines read `CEF:0|FactoryMind|FactoryMind|<version>|<event>|<event>|<severity>|<extension>`. Events about credentials, access and the audit log (`account.`, `api_token.`, `mfa.`, `session.`, `webhook.`, `team.` and `audit.` events) have severity 5 and the rest 3. The extension holds `rt` (the event time in epoch milliseconds), `externalId` (the event ID), `duid` (the account), `suid` and `suser` (the acting member, when a member acted) and labelled custom fields: `cn1` seq, `cs1` resourceId, `cs2` the exact metadata text, `cs3` prevHash and `cs4` hash. Gaps are `audit_stream.pruned` or `audit_stream.withheld` lines with `cn1` seq, `cn2` throughSeq, `cs4` hash and `cs5` the kind of gap. Header fields escape `\` and `|`, and extension values `\`, `=` and line breaks (as `\n` and `\r`); other control characters become spaces, so no value can end a line or forge a field.

## Audit collector example

A collector that starts from nothing asks for the chain from position 0 with a token that holds only audit:read:

```sh
curl -sS -H "Authorization: Bearer $FACTORYMIND_TOKEN" \
  "https://factorymind.example.com/api/v1/audit/stream?after=0&limit=2"
```

```json
{
  "data": {
    "items": [
      {
        "seq": 1,
        "throughSeq": 41,
        "gap": "pruned",
        "hash": "5360c876b5de40746cda4b97644f5933e21bc74d222c320717185ed0f0fcfbd4"
      },
      {
        "seq": 42,
        "id": "0f6a2c1e-8b4d-4f3a-9e7c-5d2b1a8f6e09",
        "accountId": "5b0e9f6c-2d1a-4c8e-9f3b-7a6d1e2c4b80",
        "event": "work_order.updated",
        "resourceId": "c41d8e2a-7f3b-4a65-b0d9-3e8f1a6c2b57",
        "metadata": {
          "version": 3,
          "status": "completed"
        },
        "metadataJson": "{\"version\":3,\"status\":\"completed\"}",
        "createdAt": "2026-08-04T09:12:44.318Z",
        "actorId": "9e1b7c3d-4a2f-4e8b-a6d5-0c7f2b9e1d43",
        "actorName": "Dana Okafor",
        "prevHash": "5360c876b5de40746cda4b97644f5933e21bc74d222c320717185ed0f0fcfbd4",
        "hash": "a1b973eb52695c98a54d22676df677b7d4666ca8945f164568ecd2c31c5c6dca"
      },
      {
        "seq": 43,
        "id": "7d3e9a5b-1c6f-4b2e-8a4d-9f0e2c7b3a61",
        "accountId": "5b0e9f6c-2d1a-4c8e-9f3b-7a6d1e2c4b80",
        "event": "work_order.completed",
        "resourceId": "c41d8e2a-7f3b-4a65-b0d9-3e8f1a6c2b57",
        "metadata": {},
        "metadataJson": "{}",
        "createdAt": "2026-08-04T09:12:44.318Z",
        "actorId": "9e1b7c3d-4a2f-4e8b-a6d5-0c7f2b9e1d43",
        "actorName": "Dana Okafor",
        "prevHash": "a1b973eb52695c98a54d22676df677b7d4666ca8945f164568ecd2c31c5c6dca",
        "hash": "c7b7972055e8ce554f440fa8745a5af222c8a1e0a968d0c3c1648ce14f954515"
      }
    ],
    "next": 43,
    "head": 60
  },
  "requestId": "b8f2d0c4-3e1a-4d6b-9c7f-2a5e8b1d0f36"
}
```

The collector starts at position 0 with the hash `genesis`:

1. The pruned gap covers positions 1-41. At the start that is expected: the collector takes the anchor's hash `5360c876…` as its link and remembers that an `audit.pruned` event must vouch for anchor 41.
2. Event 42 starts right after the gap and its `prevHash` is the anchor's hash. Its `hash` recomputes (below), so the collector keeps position 42 and `a1b973eb…`.
3. Event 43 names `a1b973eb…` as its `prevHash` and recomputes as well.
4. `next` is 43, the last position the items covered, and `head` is 60, so it asks for `after=43` next and keeps `{ "next": 43, "hash": "c7b79720…" }` in the meantime. The prune that left the anchor appended an `audit.pruned` event further on, with `throughSeq` 41 and `anchorHash` `5360c876…`; when it arrives it vouches for the anchor.

Recomputing event 42's hash in Node.js:

```js
const { createHash } = require('node:crypto');
const event = page.items[1]; // event 42 above
createHash('sha256')
  .update(event.prevHash + '\n')
  .update(
    JSON.stringify([
      event.seq,
      event.accountId,
      event.event,
      event.resourceId,
      event.metadataJson,
      event.createdAt,
      event.actorId,
    ])
  )
  .digest('hex'); // 'a1b973eb52695c98a54d22676df677b7d4666ca8945f164568ecd2c31c5c6dca'
```

`scripts/audit-collector.mjs` does all of this and needs only Node.js 22, no packages, so it can be copied to the collector's host. Run it from a scheduler, for example every minute:

```sh
FACTORYMIND_TOKEN=fmk_... node audit-collector.mjs \
  --url https://factorymind.example.com \
  --state /var/lib/factorymind-audit/state.json \
  --out /var/log/factorymind-audit/audit.ndjson
```

Each run reads pages of 1000 positions from the position in the state file (a new file starts at 0), checks them as above, appends the records it accepted to the output file as NDJSON for the SIEM's shipper and saves the position and hash it reached; both files are created readable by their owner only. It waits out 429 responses, stops after 200 pages (the next run continues) and sends the token only over HTTPS, apart from a server on localhost. The token comes from the environment, never the command line, where other users could read it.

It exits 0 when everything it read verified (`Collected 17 events up to position 60 of 60; chain verified.`), 2 on a usage or request error, and 1 when the chain fails a check, naming the position and the reason: `missing`, `out_of_order`, `pruned`, `account_changed`, `altered`, `relinked`, `unattested_anchor` or `truncated`. Records before the problem are kept and the state stays at the last good position, so every later run reports the problem until someone investigates; treat exit code 1 as a security alert. Records are appended before the state is saved, so a crash can repeat records but never loses one: deduplicate on `accountId` and `seq`. Run one collector per state file. A collector stopped for longer than the retention window reports `pruned`; once the prune schedule explains it, start a new state file, which reads the chain again from the anchor.
