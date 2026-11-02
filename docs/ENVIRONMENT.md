# Environment and secret configuration

Copy .env.example to .env.local for npm-based development. The default Docker Compose stack starts without an environment file. For custom Compose settings, use `docker compose --env-file .env.local up --build --wait` so interpolation and service configuration read the same file. Compose requires version 2.24 or newer for optional env files.

| Variable                                 | Default / owner                | Purpose                                                                                                                    |
| ---------------------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| APP_ORIGIN                               | http://localhost:9002          | Exact browser origin; public production hosts require HTTPS                                                                |
| FACTORYMIND_DB_PATH                      | ./data/factorymind.sqlite      | Persistent SQLite path; Compose fixes the container path to /app/data/factorymind.sqlite                                   |
| FACTORYMIND_REGISTRATION_TOKEN           | empty                          | Operator invitation, 32-256 characters; blank disables registration                                                        |
| FACTORYMIND_REGISTRATION_TOKEN_FILE      | unset                          | Alternative UTF-8 file-mounted invitation; never combine with a direct token                                               |
| SESSION_HOURS                            | 8                              | Session lifetime, integer 1-168                                                                                            |
| LOG_LEVEL                                | info                           | Pino fatal/error/warn/info/debug/trace; invalid values fall back to info                                                   |
| FACTORYMIND_METRICS_TOKEN                | empty                          | Opt-in Prometheus scrape secret, 32-256 characters; blank leaves /api/metrics at 404                                       |
| FACTORYMIND_METRICS_TOKEN_FILE           | unset                          | Alternative file-mounted scrape secret; never combine with a direct token                                                  |
| FACTORYMIND_ENCRYPTION_KEY               | empty                          | 32-byte key (64 hex or base64) that encrypts TOTP seeds and webhook signing secrets at rest; blank stores them unencrypted |
| FACTORYMIND_ENCRYPTION_KEY_FILE          | unset                          | Alternative file-mounted encryption key; never combine with a direct key                                                   |
| FACTORYMIND_ENCRYPTION_PREVIOUS_KEY      | unset                          | The key being replaced during rotation, so older values stay readable until `db:encrypt-secrets` re-keys them              |
| FACTORYMIND_ENCRYPTION_PREVIOUS_KEY_FILE | unset                          | File-mounted form of the previous key                                                                                      |
| PORT                                     | runtime-managed                | Standalone HTTP port; container listens on 3000                                                                            |
| HOSTNAME                                 | runtime-managed                | Bind address; container uses 0.0.0.0                                                                                       |
| FACTORYMIND_PORT                         | 9002                           | Compose host port; update APP_ORIGIN if changing it                                                                        |
| FACTORYMIND_REGISTRATION_SECRET_PATH     | unset                          | Host file path used only by the explicit Compose secrets overlay                                                           |
| NEXT_TELEMETRY_DISABLED                  | 1 in container                 | Disables Next.js telemetry                                                                                                 |
| NODE_ENV                                 | runtime                        | Set by the runtime: development in `npm run dev`, test in Vitest, production in builds, the container and smoke            |
| CI                                       | CI provider                    | Set by the CI provider; makes browser tests reject focused tests and enables bounded retries                               |
| FACTORYMIND_BROWSER_DIRECTORY            | browser runner                 | Browser server database directory that `npm run test:e2e` creates and removes; never configure it                          |
| FACTORYMIND_SMOKE_INVITATION             | isolated external smoke runner | Registration token of the server `smoke.mjs --url` checks; runs without `--url` generate their own                         |
| FACTORYMIND_TOKEN                        | audit collector                | Token with only audit:read for `scripts/audit-collector.mjs`; never read by the application                                |

CI and NODE_ENV are set by the runtime (the CI provider, Next.js, the container image and the test runners), so neither belongs in an env file. The test-runner controls are set by `npm run test:e2e` and the smoke runner, never in production.

## File-mounted secrets

Applications can consume secrets supplied by Docker Secrets, a Kubernetes projected Secret, or a secret-manager agent that writes a protected file. The application does not connect to a cloud vault or need cloud credentials. The operator owns provisioning, file permissions, rotation and backup protection.

For Docker Compose:

1. Create `.secrets/registration_token` containing one generated invitation (at least 32 characters). Restrict its host permissions. The .secrets directory is excluded from Git and Docker build context.
2. Set FACTORYMIND_REGISTRATION_SECRET_PATH to that file and keep FACTORYMIND_REGISTRATION_TOKEN blank.
3. Run `docker compose -f docker-compose.yml -f docker-compose.secrets.yml up --build --wait` with the secret path set in the shell or in the Compose --env-file.

Only the application service receives /run/secrets/registration_token. The loader reads at most 4097 bytes, rejects oversized or invalid UTF-8 content, accepts one final newline, and never includes file paths or values in errors. Empty/unreadable files and ambiguous sources fail closed. Registration stays disabled when neither source is configured.

Mounted files are read when backend configuration is resolved for a request. Atomic replacement of a mounted secret file allows invitation rotation; verify the mount mechanism propagates it. Existing passwords, sessions and API tokens are separate credentials and are not affected by invitation rotation.

## Structured error tracking

Pino emits one backend.request event for each API response. Rejected requests also emit backend.failure at warn (4xx) or error (5xx). Both carry a generated requestId; correlate it with X-Request-ID on the response. Log paths use recognized route templates, never query strings or arbitrary URL path values. Bodies, cookies, authorization headers, raw exceptions, stacks and SQL are not included.

Forward JSON stdout to your existing collector (for example a journal, CloudWatch, Loki or OpenTelemetry Collector pipeline). Group backend.failure by code/status and alert on sustained 5xx rates, readiness failures or unusual 401/403/429 volume. Set log retention and access controls separately. The default Compose driver rotates three 10 MB files; this is local retention, not off-host incident storage. No external error-tracking account is configured automatically.

Audit events in SQLite remain the account action record; request logs are operational diagnostics. Neither is a tamper-proof compliance ledger.
