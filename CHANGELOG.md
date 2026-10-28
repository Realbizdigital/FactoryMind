# Changelog

## Unreleased

### Security and reliability

- Upgrade Zod to a patched release and override the framework's transitive PostCSS dependency within major 8; dependency audit reports no known vulnerabilities at verification time.
- Add clickjacking, MIME, referrer, base URI, object embedding and browser permission headers. Remove external font requests and use a system font stack.
- Prevent stale telemetry requests from displaying one asset's readings under another selected asset.
- Add a safe page error boundary with retry navigation.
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
