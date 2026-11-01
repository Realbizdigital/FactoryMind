# 0004: Shared workspaces run requests as the owner after a role check

Status: Accepted

## Context

Records are keyed by the owning account (`user_id`) in every table, and every query is scoped by it. Maintenance is team work, though: planners, technicians and supervisors need different access to the same plant, and the record of who did what matters for safety and compliance.

## Decision

- Every account owns one workspace. Other accounts join it with single-use, hashed, expiring invitation codes and get a role: admin, planner, technician or viewer.
- Each browser session selects the workspace it acts in. On every request the dispatcher resolves the selection, re-checks the membership and the owner's member requirements (such as mandatory two-factor authentication), and checks the operation against the member's role. Only then does it run the handler with the owner as `context.user` and the member as `context.actor`.
- Roles are sets of integration scopes, growing strictly from viewer to admin. Operations concerning the signed-in person (sign-in, password, two-factor, sessions, API tokens, memberships) are `personal` and never use the selected workspace.
- The acting member travels through `AsyncLocalStorage` into every audit entry written during the request, so the owner's log names who acted without threading an actor through every function.
- When a member is removed, their next request is refused with an explanation and the session returns to their own workspace. It is never silently redirected.

## Consequences

- No query in the codebase changed to support teams. The isolation guarantees and tests that already hold for single accounts carry over.
- Authorization is concentrated in one place, listed per operation in OpenAPI, and pinned by tests.
- A workspace belongs to one owner account. Organizations with several owners, SSO, SCIM and fine-grained per-asset permissions would need a dedicated organization entity and a migration of ownership keys.
- API tokens act on their creator's own workspace. Members who need automation in a shared workspace ask the owner for a token.

## Rejected alternatives

- Re-keying every table from `user_id` to an `organization_id`: the right long-term model for multi-owner organizations, but a large migration that touches every query, for no benefit over this design at current scale.
- Per-route role checks inside handlers: they scatter authorization and cannot be checked mechanically.
