# Engineering quality and remaining work

The supplied assessment reported zero tests, no CI or lint configuration, no environment example, and a large sidebar module. This change adds executable checks rather than asserting a new third-party score.

| Area            | Verification added                                                                                                                                 |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tests           | 25 tests: server action success, validation and failure paths; optimization form defaults, errors and submission fields; sidebar toggle regression |
| Coverage        | Server actions: 100% lines, statements and functions; 84.21% branches. Other application files are not included in this coverage claim.            |
| CI              | Required lint, formatting, TypeScript, tests and build; separate advisory dependency audit                                                         |
| Setup           | Locked npm installation, Node 22, environment example, runtime-only Docker credentials                                                             |
| Maintainability | Sidebar split into four modules below 300 lines, preserving the public import path                                                                 |
| Robustness      | Bounded text, goal allowlist, video MIME/size checks, live-image validation, redacted JSON failure events                                          |

## Security limits

After compatible dependency updates, the local production audit reports 64 affected packages: 59 moderate, 5 high, zero critical. The complete development and production tree reports 70: 59 moderate, 11 high, zero critical. Counts are a snapshot and may change as npm publishes advisories.

Remaining high production findings involve Zod 3, Genkit/OpenTelemetry dependencies and Next.js's nested PostCSS. The audit job remains advisory and must be reviewed before deployment. A clean audit is not claimed. Avoid untested major-version overrides of transitive packages.

The application is a simulation and has no authentication, per-user quotas, persistent telemetry backend, or real hardware safety protocol. Server actions can call a paid provider. Add access controls and request budgets before a public production deployment. MIME validation checks the declared type; it does not inspect media bytes.

Docker execution was not verified locally because Docker is unavailable. AI tests use mocked providers; successful live Gemini requests require a real key and were not exercised. Longer maintenance history, independent contributors and production reliability require ongoing real work.
