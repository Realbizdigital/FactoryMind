# 0006: Encrypt server-readable secrets with an operator key

Status: Accepted

## Context

Passwords, session tokens, API tokens and recovery codes are stored as hashes because the server only compares them. TOTP seeds and webhook signing secrets are different: the server must read them to verify codes and sign requests. Until this decision they sat in the database in plain form, so anyone holding a copy of the database or a backup could generate a user's codes or forge signed webhook events.

## Decision

- Encrypt these values with AES-256-GCM under a 32-byte key supplied by the operator in `FACTORYMIND_ENCRYPTION_KEY` (or a mounted `_FILE`), never stored in the database.
- Each value gets a random 96-bit nonce and records the key's short identifier, in the form `enc:v1:<key id>:<nonce>:<ciphertext and tag>`. The owning record (`totp:<user>` or `webhook:<id>`) is bound in as additional authenticated data, so a ciphertext moved to another row fails authentication instead of decrypting.
- Encryption is opt-in. Without a key, values are stored and read as before, so existing deployments keep working. With a key, new values are sealed immediately. `db:encrypt-secrets` seals older plain values, and during rotation, with the old key in `FACTORYMIND_ENCRYPTION_PREVIOUS_KEY`, re-keys everything in one transaction that changes nothing if any value fails to open.
- At startup the server logs when values are unencrypted or sealed with a key it does not have, instead of failing later with an unexplained error.

## Consequences

- Database files and backups alone no longer reveal TOTP seeds or webhook secrets.
- The key becomes a critical secret with its own backup. Losing it disables two-factor sign-in (recoverable with `db:reset-mfa`) and webhook signing (recoverable by rotating each webhook's secret).
- A host compromise that reads both the database and the process environment still exposes the secrets. A hardware security module or external key management service would be the next step.

## Rejected alternatives

- Deriving the key from a user's password: the dispatcher signs webhooks with no user present, and TOTP must be verified before the password session exists.
- Encrypting the whole database (SQLCipher or similar): a larger operational change and a native dependency, for records that are mostly not secret.
