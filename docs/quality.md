# Engineering quality and remaining work

The supplied assessment reported zero tests, no CI or lint configuration, no environment example, and a large sidebar module. This change adds executable checks rather than asserting a new third-party score.

| Area            | Verification added                                                                                                                                                                                                                                   |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tests           | 25 tests: server action success, validation and failure paths; form submission and saved reporting workflows; capacity formulas and validation; camera lifecycle, sequential requests, stale responses and session limits; sidebar toggle regression |
| Coverage        | Server actions: 100% lines, statements and functions; 88.46% branches. Report storage/export, capacity calculations and the live-session controller have separate enforced coverage thresholds; this is not whole-application coverage.              |
| CI              | Required lint, formatting, TypeScript, tests and build; separate advisory dependency audit                                                                                                                                                           |
| Setup           | Locked npm installation, Node 22, environment example, runtime-only Docker credentials                                                                                                                                                               |
| Maintainability | Sidebar split into four modules below 300 lines, preserving the public import path                                                                                                                                                                   |
| Robustness      | Bounded text, goal allowlist, video MIME/size checks, live-image validation, redacted JSON failure events                                                                                                                                            |

## Security limits

After compatible dependency updates, the local production audit reports 64 affected packages: 59 moderate, 5 high, zero critical. The complete development and production tree reports 70: 59 moderate, 11 high, zero critical. Counts are a snapshot and may change as npm publishes advisories.

Remaining high production findings involve Zod 3, Genkit/OpenTelemetry dependencies and Next.js's nested PostCSS. The audit job remains advisory and must be reviewed before deployment. A clean audit is not claimed. Avoid untested major-version overrides of transitive packages.

The application is a simulation and has no authentication, per-user quotas, persistent telemetry backend, or real hardware safety protocol. Server actions can call a paid provider. Add access controls and request budgets before a public production deployment. MIME validation checks the declared type; it does not inspect media bytes.

Docker execution was not verified locally because Docker is unavailable. AI tests use mocked providers; successful live Gemini requests require a real key and were not exercised. Longer maintenance history, independent contributors and production reliability require ongoing real work.

## Product additions

The reporting placeholder is now a working browser-local report workflow with opt-in named summaries, date/type/status/text filters, review states, confirmed deletion, sample data, and safe CSV exports. Capacity Planning provides a deterministic baseline/scenario comparison with explicit formulas and zero-baseline handling. Health checks require no paid provider calls. Mobile navigation and recovery controls make the existing tools accessible on smaller screens.

Live analysis no longer requests a camera automatically. It cleans up pending permission requests, stops tracks on navigation/backgrounding, ignores stale results, resizes snapshots and avoids overlapping provider requests. Each session is capped at 12 calls. This does not replace backend authentication or spending quotas. Reports remain local to one browser and are not a multi-user system.
