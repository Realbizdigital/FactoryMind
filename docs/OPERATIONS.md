# Operating FactoryMind

## Provision and deploy

1. Install the supported Node runtime or build the Docker image. Run npm ci from the committed lockfile.
2. Configure APP_ORIGIN and a persistent FACTORYMIND_DB_PATH. Keep registration disabled except during invitation-based account provisioning.
3. Before an upgrade, create a consistent backup with npm run db:backup -- /protected/new-snapshot.sqlite. Verify its integrity using a separate FACTORYMIND_DB_PATH.
4. Deploy the tested build and run npm run db:migrate. Readiness also applies missing migrations; keep readiness checks away from untrusted deployment binaries.
5. Check /api/health for process liveness and /api/ready for database readiness. Exercise a test account, planning workflow and private workspace. Run automated smoke tests only against isolated data.
6. Confirm TLS, host filesystem permissions, reverse-proxy request limits and off-host backup delivery. Keep database volumes out of ephemeral/serverless filesystems.

## Signals and response

| Signal                   | Investigation                                                                     | Action                                                                                       |
| ------------------------ | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Liveness unavailable     | Process/container state and host resources                                        | Restart through the service manager after identifying the cause                              |
| Readiness 503            | Application logs, database path permissions, disk space, migration compatibility  | Preserve data, restore access or deploy a compatible binary; do not delete the database      |
| Repeated 401/403         | Expired/revoked credential, wrong Origin, missing scope, user session             | Rotate or reissue the intended credential; do not weaken access checks                       |
| 409 version conflict     | Another writer updated a record                                                   | Reload and review changes before resubmitting                                                |
| 409 storage limit        | Account record counts and retention policy                                        | Export/back up, then run approved pruning; never silently discard incoming data              |
| 429                      | Per-token/account/authentication budget and Retry-After                           | Back off and correct polling/retry behavior                                                  |
| Dependency audit failure | Advisory, affected dependency path and available patch                            | Upgrade or isolate the affected component, run checks and document any unresolved exposure   |
| Rising 5xx or latency    | factorymind_http_requests_total by status and duration histogram by route         | Correlate with backend.failure logs and readiness; scale back load or roll back              |
| Webhook disabled         | The webhook's delivery log (status, HTTP code, error) and the receiver's own logs | Fix the receiver or URL, enable the webhook again, then redeliver the failed events you need |

With `FACTORYMIND_METRICS_TOKEN` configured, scrape `GET /api/metrics` and alert on the 5xx share of `factorymind_http_requests_total`, high percentiles of `factorymind_http_request_duration_seconds` and sustained 401/403/429 growth. Use X-Request-ID to correlate API errors with structured logs. Do not paste credentials or complete private payloads into incident reports.

## Backup and restore drill

Run backups with SQLite VACUUM INTO through the CLI; copying only an active database file may omit WAL content. Protect the snapshot and test restoration on a separate host/path. Never overwrite a live database as a first diagnostic step.

Stop application writers before switching to a restored file. Keep the failed database and its WAL/SHM files together for investigation. Set FACTORYMIND_DB_PATH to the restored copy, run db:check, start the matching application version and verify expected records, versions and account isolation. The automated test:smoke runner performs a disposable version of this drill, including restored session/token access and replay markers.

Migrations are forward-only. A previous binary refuses a newer schema; rollback means deploying the matching pre-upgrade backup and binary, with explicit acceptance of changes made after that snapshot. Establish backup frequency, recovery point and recovery time objectives for your deployment and prove them in a drill.

## Webhook delivery

Webhooks are delivered by the application process itself: there is no separate worker or queue service. Run one application instance per database so queued deliveries are not attempted twice. Delivery needs outbound HTTPS from the host; where an egress firewall is used, allow the receivers' public addresses on the ports in use. The application already refuses private, loopback and metadata addresses, and an egress policy adds a second layer. Logs record `webhook.dispatch_failed` and `webhook.record_failed` events. Queued deliveries survive restarts and resume when the server starts.

## Credential incident

If the encryption key may be exposed, generate a new one, move the old key to `FACTORYMIND_ENCRYPTION_PREVIOUS_KEY`, restart, run `npm run db:encrypt-secrets`, then remove the previous key and restart again. If a webhook signing secret is exposed, replace it from the account panel (password required) and update the receiver. If a person loses both their authenticator and their recovery codes, verify their identity out of band, then run `npm run db:reset-mfa -- EMAIL` (or `docker compose exec -T factorymind node database-cli.mjs reset-mfa EMAIL` in a container); it turns the second factor off and signs out their sessions. If a team member's account is compromised, the workspace owner or an admin removes them from the team, which takes effect on their next request. Revoke the affected integration token or every token from the account panel. Change the password to revoke sessions and API tokens together. Rotate an exposed registration invitation in the deployment environment. Audit account activity and infrastructure logs around the exposure window. Signing out a browser alone does not stop integrations.

## Retention

Back up and confirm policy before npm run db:prune -- DAYS. It deletes expired sessions/counters and old telemetry, audit rows, batch replay markers, resolved alerts and finished webhook deliveries. Reports, assets, accounts, work orders, alert rules and active alerts remain. Once a batch marker is pruned an old retry is a new upload. Run maintenance through a controlled scheduler, record outcomes and monitor disk usage; no scheduler is installed by the application.

## Maintenance from a Docker-only host

The production image includes a bundled database CLI; no host Node installation or TypeScript runtime is needed:

```sh
docker compose exec -T factorymind node database-cli.mjs integrity
docker compose exec -T factorymind node database-cli.mjs backup /app/data/backups/new-snapshot.sqlite
docker compose exec -T factorymind node database-cli.mjs prune 90
```

Choose a new backup filename each time. Container-local backups on the same volume are an intermediate step, not disaster recovery: copy verified snapshots to protected off-host storage. The CLI uses the same FACTORYMIND_DB_PATH and forward-only migrations as the application. CI verifies that the bundled CLI can inspect the live database, create a consistent backup and validate that backup from inside the image.

## Retrying a release publication

The Publish release container workflow accepts an existing stable tag through workflow_dispatch. Use the workflow from main and provide the original tag. It validates the version against the checked-out tagged package/lockfile, confirms main ancestry, and builds that exact commit. Source identity labels and commit tags use the checked-out source SHA, not the workflow branch SHA. Never move an existing release tag to repair publication tooling.

Registry digest discovery pulls the GHCR version tag first and selects only the matching fully qualified registry repository digest; a local build alias is not a valid distribution reference. Release publication then pulls this immutable reference and checks source/version labels before attaching release assets. A failed read-back prevents release completion.
