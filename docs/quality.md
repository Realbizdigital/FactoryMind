# Quality and operational limits

## Verification

The test suite covers account authentication, session expiry and revocation, account ownership, optimistic edit versions, atomic imports and telemetry batches, work-order transitions, request limits, SQLite backups and migration integrity. Coverage thresholds are defined in vitest.config.ts. Run npm test for current measurements.

CI checks installation, lint, formatting, TypeScript, tests and the production build. A blocking job checks all dependency vulnerabilities. Production HTTP smoke verifies backup/restore. Chromium tests exercise user workflows and automated WCAG checks. CI also builds/tests Docker, uploads scoped coverage and a runtime SBOM, and runs CodeQL. Review current run results before deployment.

## Deployment boundaries

- Accounts own private records and can share them as workspaces with role-based members. Optional TOTP two-factor authentication protects sign-in and can be required of members; SSO, email verification and recovery emails are not implemented.
- Registration requires an operator invitation and is disabled by default.
- SQLite requires a persistent local volume on a durable host. It is not a distributed database or encrypted backup service.
- Browser reports stay local unless users explicitly choose the server destination or import them.
- Historical report kinds and metrics remain readable for data compatibility. Capacity planning is the supported report-producing workflow.
- Telemetry is numeric HTTP storage, not an automatic sensor connector or calibration system.
- Work orders and asset statuses are records, not machinery commands. Dashboard visuals are simulations.
- Audit rows are hash-chained per account and verifiable, and pruning keeps the chain intact; they share the database, so keep head hashes elsewhere for stronger guarantees.
- Validate Docker volume permissions, backups, health checks, TLS and monitoring in the deployment environment.

See the README and API reference for setup, supported workflows, recovery procedures and current resource limits.
