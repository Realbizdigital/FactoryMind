# 0005: TOTP with recovery codes as the second factor

Status: Accepted

## Context

Passwords leak, through reuse, phishing and infostealers. Accounts can hold operational data from several plants and, through webhooks and tokens, can send it elsewhere. The application has no email or SMS service, and many deployments run without internet access from the server.

## Decision

- Use RFC 6238 time-based one-time passwords (SHA-1, six digits, 30-second steps), which every authenticator app supports and which work offline.
- Enrolment returns a new secret and turns on only after a correct code. It issues ten single-use recovery codes, shown once and stored as SHA-256 hashes, and signs out every other session because those were created without the second factor.
- A code is valid for one step either side of the current one, and each step can be used only once per account. This blocks replay of an observed code.
- Sign-in reports `MFA_REQUIRED` only after the password verifies, and consumes the code in the same transaction that creates the session. Password changes, turning the factor off and replacing recovery codes also require a code. Every code-accepting path is rate-limited per account.
- Workspace owners can require two-factor authentication for members.

## Consequences

- A stolen password alone no longer opens an account that has it enabled, and owners can enforce it for their team.
- The TOTP secret has to be stored in readable form so the server can verify codes. Database and backup protection is part of the control.
- There is no out-of-band recovery. Users who lose both their authenticator and their recovery codes need an operator to reset the account in the database.

## Rejected alternatives

- SMS or email codes: they need delivery infrastructure many deployments lack, and they are weaker than TOTP.
- WebAuthn passkeys: the strongest option and a planned addition, but they need a stable relying-party origin and more client work. TOTP covers the most deployments today.
