# Quality verification and remaining limits

The original assessment reported no tests, CI or lint configuration. The project now includes working report/planning workflows and an account-owned persistent backend. This document records the measured scope, not an external score or valuation.

## Verified engineering scope

| Area              | Current evidence                                                                                                                                                     |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tests             | 150 passing tests covering UI actions, planning/report logic, camera lifecycle, real SQLite services, HTTP adapters, authentication, ownership, quotas and readiness |
| Selected coverage | Combined measured business logic: 94.25% lines, 88.21% branches; backend group: 93.2% lines and 88.4% branches; server actions: 100% lines and 91.42% branches       |
| CI                | Install, lint, formatting, TypeScript, coverage-enforced tests and production build; advisory production audit                                                       |
| Persistence       | Checksum-verified forward migrations, SQLite transactions, foreign keys, WAL and optimistic resource versions                                                        |
| Accounts          | Invited signup, scrypt password hashes, opaque digested sessions, expiry/revocation/password changes and account isolation                                           |
| Paid analysis     | Session checks and atomic persisted minute/day reservations shared across REST and server actions                                                                    |
| Operations        | Asset registry, bounded telemetry batches, maintenance status lifecycle, immutable-via-API audit metadata and account totals                                         |
| Data safety       | Atomic imports/batches, replay-safe report client IDs, strict input contracts, streamed size limits and CSV formula protection                                       |
| Recovery          | Verified migration, read-only integrity, consistent backup and retention CLI commands against isolated test data                                                     |
| Documentation     | Comprehensive README, detailed HTTP reference, OpenAPI 3.1 specification and runtime environment example                                                             |
| Deployment        | Standalone Node start helper, non-root image and persistent-volume Compose configuration                                                                             |

Coverage refers only to modules explicitly listed in vitest.config.mts. It does not represent the whole UI, all possible concurrency schedules, a security audit or industrial validation. Provider calls are mocked in tests. No real factory hardware is contacted.

## Dependency audit

Compatible updates removed the initially reported critical advisories. The last measured production audit reported 64 affected packages: 59 moderate, 5 high and zero critical. The full tree reported 70: 59 moderate, 11 high and zero critical. Counts can change as advisories are published; use CI's current output before deployment.

Remaining production findings involve upstream Genkit/OpenTelemetry, Zod and framework PostCSS dependencies. The audit job is advisory and visibly reports failure while these remain. A clean vulnerability audit is not claimed; untested major-version overrides are not presented as fixes.

## Operational and product boundaries

- Accounts are private per user. There are no shared organizations, roles, external identity providers, MFA, email verification or recovery emails.
- Registration requires an operator invitation and is disabled by default. Lost-account recovery requires an explicitly designed operator procedure; there is no hidden default password.
- SQLite needs one durable host/local volume. It is not a distributed database, immutable audit ledger or encrypted backup service.
- Request budgets count attempts, not money. Failed provider calls remain counted. No provider cancellation guarantee, durable queue or invoice-level cost tracking is implemented.
- Browser reports remain local unless users select the server destination or explicit import. Media is not persisted; numeric telemetry submitted to the backend is persisted.
- Telemetry is an authenticated HTTP storage contract, not an automatic sensor connector, calibration system or trusted hardware-provenance check.
- Work orders and asset statuses are records, not machinery commands. Simulated deployment does not execute OTA updates or safety protocols.
- Uploaded MIME declarations and sizes are checked, but media content is not malware-scanned or certified for industrial safety.
- Docker is unavailable in this development environment. Its deployment configuration must be exercised on a Docker-capable host.
- Real paid Gemini requests have not been exercised in verification. Keys, model access and provider budgets require deployment-specific checks.
- Backups, encryption, TLS, host access controls, retention scheduling and external monitoring remain operator responsibilities.

The README and API reference distinguish implemented behavior from future integrations. Historical maintenance quality and external valuation require real ongoing work; no artificial contributors, backdated commits or score claims are introduced.
