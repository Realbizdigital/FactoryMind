# Security policy

## Supported versions

Security fixes target the current default branch. Install the latest tested commit and review dependency audit results before deployment. Historical tags are snapshots; they are not promises of long-term support.

## Reporting a vulnerability

Use the repository Security tab to report a vulnerability privately when private reporting is enabled. Do not publish credentials, database files, customer records or exploit details in public issues. Include the affected commit, deployment configuration with secrets removed, reproducible steps, expected access boundary and observed result. Maintainers assess reports and coordinate a fix before public disclosure. No response-time or bounty commitment is made.

## Deployment requirements

- Use HTTPS outside localhost and set APP_ORIGIN to its exact public origin. Terminate TLS at a controlled reverse proxy and configure HSTS there for the production domain.
- Protect the SQLite volume, backups, environment files and integration secret manager with host access controls. Backups contain private records and password hashes.
- Keep invitation-based registration disabled unless provisioning accounts. Rotate exposed invitations and replace compromised credentials immediately.
- Assign minimal token scopes and short expiry; bind machine collectors to an asset. Password changes revoke sessions and API tokens. Signing out a browser does not revoke integration tokens.
- Run npm run audit after a clean npm ci. CI treats every currently reported dependency vulnerability as a failure. Review dependency updates rather than merging them automatically.
- Review dependency overrides on framework updates. The Next.js PostCSS override selects a patched version within PostCSS major 8; removing it requires a clean audit and production build.

See [the threat model](docs/THREAT-MODEL.md) and [operations guide](docs/OPERATIONS.md) for boundaries and incident response.
