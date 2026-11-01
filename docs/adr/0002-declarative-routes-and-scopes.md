# 0002: One declarative route table drives access, docs and telemetry

Status: Accepted

## Context

Authorization bugs usually come from a route that forgot its check, or from documentation that says one thing while the code does another. Integration tokens need least-privilege scopes, browser sessions need extra protections, and shared workspaces need role checks.

## Decision

Every `/api/v1` operation is declared once in `src/server/routes/*` as a pattern, method and access level:

- `public`: anyone, before authentication.
- `session`: a browser session only. Inside a shared workspace, a `team` level says who may call it (`personal`, `member`, `admin`, `owner`), and it defaults to `owner`.
- An integration scope such as `work-orders:write`: a session, or a token holding that scope.

The dispatcher derives token checks, workspace role checks, 405 answers and metric/log path templates from this table. Tests compare it to `docs/openapi.json`: the same operations, the same `x-required-scope`, `x-workspace-roles` and `x-workspace-access` on each, and a row in `docs/API.md` for every path. They also pin the list of session operations open to workspace members.

## Consequences

- A new route cannot ship without an explicit access decision. If its docs disagree with the code, CI fails.
- Roles in shared workspaces are scope sets, so token permissions and member permissions cannot drift apart.
- Metrics and logs use route templates, never raw paths, which keeps label cardinality bounded and identifiers out of telemetry.
- Handlers still have to scope every query by `context.user.id`, and isolation tests enforce that. The table decides who may call an operation; it does not decide which rows they get.

## Rejected alternatives

- Per-handler checks: flexible, but easy to forget and impossible to audit mechanically.
- Generating OpenAPI from code: it would hide decisions in a generator. Hand-written docs, checked against the table, keep the contract readable.
