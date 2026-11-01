# Threat model

## Assets and trust boundaries

Private reports, telemetry, asset metadata, work orders, maintenance schedules, alert rules and alerts belong to an individual account. Browser-local reports stay on that browser until explicitly copied to the server. Passwords, invitations, session cookies and integration credentials are secrets. SQLite and its backups are trusted storage controlled by the host operator.

Untrusted inputs cross the HTTP boundary into the Node service. Browser cookies and Bearer tokens are separate authentication modes. A reverse proxy and deployment host sit outside the application boundary. This application records operational information; it does not command machinery or implement safety interlocks.

| Threat                              | Implemented control                                                                                                                     | Remaining boundary                                                                       |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Account data disclosure             | Owner-qualified queries, opaque IDs, isolation tests                                                                                    | Host/database administrators can read stored records                                     |
| Cross-site cookie writes            | Exact configured Origin, HttpOnly SameSite=Lax cookies                                                                                  | TLS, host security and browser session safety remain required                            |
| Stolen integration token            | Hash-only storage, scope checks, optional asset binding, expiry, revocation                                                             | The full secret can be used until revoked or expired                                     |
| Password disclosure                 | Salted scrypt hashes, no password logging, password-proof token creation                                                                | No MFA or email recovery service                                                         |
| Oversized/malformed requests        | Stream byte caps, bounded Zod schemas, strict JSON parsing                                                                              | Reverse proxy should also bound request size and connection duration                     |
| Brute force and resource abuse      | Persistent account/global authentication budgets and API/token budgets                                                                  | No distributed edge DDoS protection; invalid-token flood protection belongs at the proxy |
| Lost updates                        | Version checks inside transactions                                                                                                      | Clients must reload conflicts and reapply intentional changes                            |
| Telemetry retry duplicates          | Transactional account/asset batch marker and normalized payload digest                                                                  | Replay protection ends when the operator prunes that marker                              |
| SQL injection                       | Parameterized values and fixed query structure                                                                                          | SQL identifiers and schema definitions are application-owned                             |
| CSV formula execution               | CSV cell escaping and formula-prefix neutralization                                                                                     | Handle exported files according to organizational policy                                 |
| Clickjacking and resource embedding | DENY frame header, frame-ancestors none, base-uri self, object-src none                                                                 | This CSP does not restrict script sources; it is not XSS immunity                        |
| Dependency compromise               | Lockfile, clean install, blocking audit, Dependabot, pinned action commits, CodeQL                                                      | Advisories and static analysis cannot detect every vulnerability                         |
| Backup or disk loss                 | Consistent SQLite snapshot, integrity check and automated restore smoke                                                                 | Off-host encrypted copies and disaster recovery are operator responsibilities            |
| Metrics disclosure                  | /api/metrics is 404 until configured, then needs a 32+ character Bearer secret                                                          | Counts reveal traffic volume by route; protect the scrape secret and network path        |
| Metrics label cardinality           | Labels use the fixed method set, route templates and status codes, never raw paths                                                      | Per-process counters reset on restart and are not aggregated across replicas             |
| Bulk export of account data         | Session-only account export, five per hour, audited, no credential hashes                                                               | A stolen browser session can download the account's records                              |
| Alerting or schedule amplification  | One active alert per rule, 200 rules, bounded resolved history, 500 schedules and one order per occurrence; limits never fail ingestion | A compromised account can still fill its own work-order limit                            |

## Audit and observability

API logs include a request ID, method, path, status and elapsed time; they omit bodies and credentials. Database audit events record account actions with bounded metadata. Logs and audit rows are neither independently signed nor tamper-proof. Retention pruning is explicit. Configure infrastructure log access, alerting and retention separately.

## Verification and exclusions

Authorization, expiry, revocation, malformed input, concurrency conflicts, rollback and migration checks run against SQLite. Production smoke verifies headers, Origin rejection, scoped access, replay protection, aggregates and restored persistence. Browser tests check complete user workflows. CodeQL and dependency audit run in GitHub Actions. These provide evidence for the implemented controls; they do not constitute an independent penetration test or regulatory certification.
