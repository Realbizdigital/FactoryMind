# 0001: One SQLite database per deployment, accessed synchronously

Status: Accepted

## Context

FactoryMind serves a plant or a small group of plants. Write volume is dominated by telemetry batches and maintenance records, measured in requests per second, not thousands. Most operators run it on a single host or container next to the plant network and have no database administrator. The things that hurt them are lost data, failed upgrades and backups nobody tested.

## Decision

Each deployment uses one SQLite file through Node's built-in `node:sqlite` `DatabaseSync` connection, in WAL mode with foreign keys on and `STRICT` tables. Every multi-statement change runs inside `transaction()` (`BEGIN IMMEDIATE`). Transaction callbacks are synchronous by rule; nothing is awaited inside them. Schema changes are forward-only numbered migrations with stored checksums. Backups use `VACUUM INTO`, and the release smoke test restores one and checks it.

## Consequences

- No database server to run, secure or upgrade. Backup and restore are a file copy with an integrity check.
- Because transaction bodies are synchronous on one connection, no other request can interleave inside a transaction. Business invariants such as stock balances, checklist gates and invitation single-use hold without row locks.
- Integrity rules live in the schema as well as the code: `CHECK` constraints, unique indexes and foreign keys catch bugs that slip past validation.
- One process owns the file. Horizontal scaling, multi-region writes and very high write rates need a different design. Background work (webhook delivery) assumes one instance per database.
- Long-running reports must stay bounded (limits, windows, indexed queries), because a slow statement blocks other requests.

## Rejected alternatives

- PostgreSQL from the start: better for scale-out, but it adds an always-on dependency and operational burden that most target deployments cannot carry, for headroom they do not need yet.
- An ORM: it hides query shape and transaction boundaries, which this design relies on being explicit.
