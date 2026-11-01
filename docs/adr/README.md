# Architecture decision records

Each record states a decision that shapes the system, the forces behind it, and what it costs. Records are not rewritten when a decision changes; a new record supersedes the old one and both stay here.

| ID                                              | Decision                                                       | Status   |
| ----------------------------------------------- | -------------------------------------------------------------- | -------- |
| [0001](0001-single-node-sqlite.md)              | One SQLite database per deployment, accessed synchronously     | Accepted |
| [0002](0002-declarative-routes-and-scopes.md)   | One declarative route table drives access, docs and telemetry  | Accepted |
| [0003](0003-transactional-webhook-outbox.md)    | Webhooks are queued in the business transaction (outbox)       | Accepted |
| [0004](0004-shared-workspaces.md)               | Shared workspaces run requests as the owner after a role check | Accepted |
| [0005](0005-totp-second-factor.md)              | TOTP with recovery codes as the second factor                  | Accepted |
| [0006](0006-encrypt-server-readable-secrets.md) | Encrypt server-readable secrets with an operator key           | Accepted |

Write a new record when a change alters a guarantee in one of these, adds a datastore or external dependency, or changes how identity or authorization works. Use the next free number and the structure of the existing records: context, decision, consequences, and the alternatives that were rejected.
