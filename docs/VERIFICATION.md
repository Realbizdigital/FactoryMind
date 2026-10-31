# Reproducible verification

The repository's release evidence comes from executed checks, not source-file heuristics. All supported commands are recorded in package.json and GitHub Actions.

## Fresh checkout

Use Node 22.13+ (CI covers Node 22 and 24). `npm run test:all` runs every offline step below except the audit and browser tests in one command. The full sequence is:

```sh
npm ci
npm run lint
npm run format:check
npm run typecheck
npm test
npm run test:coverage-gate
npm run audit
npm run build
npm run test:artifact
npm run test:smoke
npx playwright install chromium
npm run test:e2e
```

## Coverage gate

The authoritative configuration is vitest.config.ts. npm test invokes vitest run --coverage. Global minimums are 90% lines, statements and functions, and 80% branches. Scoped server, shared logic and dashboard thresholds are also enforced. A failed threshold is a nonzero test exit code and fails every verify job in CI.

The test:coverage-gate command proves the failure path: it runs a limited real test selection under deliberately unattainable 100% thresholds and requires a normal test-process exit caused specifically by insufficient coverage. A crash, import error, timeout or unexpected success fails this probe. Probe reports use a separate temporary directory and do not overwrite normal coverage artifacts.

Scope includes server services, shared logic, dashboard components, API handlers and the root error boundary. Generated UI primitives, illustration metadata and tests are excluded. Reported coverage is not whole-repository coverage, proof of absence of defects or a hardware safety claim.

## Isolated runtime

```sh
docker compose up --build --wait
curl --fail http://localhost:9002/api/health
curl --fail http://localhost:9002/api/ready
```

This starts the app and its SQLite backing store on one named persistent volume; no sibling database or external service is required. Registration defaults to disabled. Use --env-file .env.local for customized settings. Stop with docker compose down; add --volumes only when deliberately deleting disposable data.

CI builds and starts this exact Compose stack from a fresh checkout, waits for readiness and exercises the HTTP API. Production smoke additionally verifies a consistent SQLite backup, read-only integrity and referential checks, restoration, persisted reports/work orders and telemetry replay protection. Browser tests use a separate server/database for planning, account/workspace actions, token management, mobile overflow and automated accessibility checks.

## Release identity

Stable tags must match package.json and both lockfile versions. The release workflow requires the tagged commit to be reachable from main, reruns lint/types/audit/tests/coverage-gate, builds a container from that source and smoke-tests it before pushing to GHCR. Version and commit tags plus an OCI revision label identify the image. Deploy by digest when reproducibility matters. Publishing an image is distinct from deploying to an organization's production host; host access and a target environment must be configured by its operator.

An initial verified semantic release is useful evidence of a reproducible snapshot. It does not create years of production experience or additional human contributors. Preserve genuine history and pair future fixes/features with behavioral tests.

The standalone artifact gate rejects copied source/test/runtime data directories, environment files and SQLite files. Runtime-provided database and mounted-secret paths explicitly opt out of build-time tracing, and sensitive source paths are also excluded by configuration. The production image contains a bundled maintenance CLI and its dependency license notice; the restore smoke runner exercises that exact CLI.

## Private-repository security checks

Semgrep Community Edition runs the repository-owned dynamic-code, request-to-raw-SQL and TLS rules locally with metrics/version checks disabled. Rule fixtures verify unsafe and safe cases before the source scan; these fixtures are parsed, never executed. The rules are focused policy checks, not a replacement for a complete security audit. Pinned/checksum-verified Gitleaks scans all Git history with redacted output. Reports remain private Actions artifacts when the repository is private.

GitHub CodeQL is enabled for public repositories, or when the operator sets the ENABLE_CODEQL repository variable after enabling the necessary GitHub Code Security entitlement. Private repositories without that entitlement use the Community Edition/history-scanning jobs instead of failing an unavailable paid integration. Nothing changes repository visibility or purchases a security plan.

Release publishing checks existing GHCR package visibility before sending private source. An existing non-private package is rejected; a new package uses GHCR's default private visibility. Do not change registry visibility without reviewing what code it exposes.
