# Contributing

## Reproduce the environment

Use Node.js 22.13 or newer (CI covers Node 22 and 24). Install with npm ci and follow the README environment configuration. Use an isolated database for experiments. Never copy production credentials or private records into a test fixture.

Before submitting a change, run `npm run test:all` (all offline checks, build and production smoke), or the individual steps:

```sh
npm run lint
npm run format:check
npm run typecheck
npm test
npm run audit
npm run build
npm run test:smoke
npx playwright install chromium
npm run test:e2e
```

The smoke runner creates a disposable database, starts a production server, exercises the API, verifies a backup/restore and removes its own temporary directory. `scripts/smoke.mjs` runs the area checks in `scripts/smoke/` in order, passing each the records earlier areas created; a new feature adds its check to the area it belongs to, or a new area module, and its name to the final summary line. Browser tests use their own isolated server and database. Do not point either runner at a production service. Container verification runs in CI; locally use the README Docker instructions.

## Change scope

Keep each fix or feature in a focused commit with its behavioral regression tests. Explain the user-visible problem, resulting behavior, checks performed and remaining limitations. Avoid mixing formatting changes into unrelated features. Preserve real authorship and history. Use branches and pull requests for review when working with other contributors.

## Commit messages

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/): an imperative subject of the form `type(scope): description` in at most 72 characters, then a blank line and a body that explains why the change was made.

- Types: `feat` for a new capability, `fix` for a bug fix, `refactor` for a change that keeps behaviour, `perf`, `test`, `docs`, `ci`, `build` for the build, container or dependencies, and `chore` for other repository upkeep.
- The scope is optional and names the area in lower case, such as `webhooks`, `work-orders` or `env`.
- `!` before the colon marks a breaking change; say in the body what callers must change.
- Merge commits and the `Revert "..."` commits Git writes are accepted as they are.

```text
feat(permits): print permits with blanks for signatures
fix(webhooks): stop retrying deliveries of a deleted webhook
refactor(contracts): split request schemas into per-domain modules
feat(api)!: require If-Match on work order updates

Integrations must send the ETag of the order they read.
```

`npm ci` and `npm install` point Git at `.githooks/` when run inside a Git checkout, and its `commit-msg` hook runs `scripts/check-commit-message.mjs` on every message. Check a message or a range by hand with `node scripts/check-commit-message.mjs <file>` or `node scripts/check-commit-message.mjs --range origin/main..HEAD`. CI checks every commit of a pull request the same way.

## Dependency constraints

package.json overrides minimatch to 11.x because the denial-of-service advisory GHSA-g3hv-75wg-m249 has no fix for 3.x. Some rules in eslint-plugin-import, eslint-plugin-jsx-a11y and eslint-plugin-react still call the minimatch 3 function export and crash on 11.x (for example import/order, jsx-a11y/label-has-associated-control and react/jsx-pascal-case). `src/test/lint-minimatch.test.ts` fails if the lint configuration enables any of them. Drop the override once those plugins move to minimatch 11.

## Contracts and data

Validate all external input and enforce account ownership in the service layer. Never trust client-side role, asset or account IDs. Update docs/API.md and docs/openapi.json together with endpoint changes. API responses use data/requestId or error/requestId envelopes. Preserve compatibility with persisted report data.

Never edit an applied database migration. Add the next version, test a fresh database and upgrade from the preceding schema, and exercise recovery with a compatible backup. Transactions must include data writes, deduplication markers and related audit events.

## Tests and coverage

Use real isolated SQLite databases for persistence and authorization behavior. Mock network calls only in component tests. Browser tests verify production forms and WCAG checks with Chromium and axe. Automated accessibility checks complement keyboard and assistive-technology review; they do not certify full accessibility.

Coverage includes server code, shared logic, dashboard components, API route handlers and the error boundary. Generated UI primitives, illustration metadata and test files are outside this product-code coverage scope. Coverage artifacts are uploaded by CI. Keep existing thresholds; increase them with additional behavioral tests, never by excluding difficult code.

## Releases

Update CHANGELOG.md with actual changes and migration implications. Run the release checks from a clean checkout, verify GitHub jobs, and tag the exact tested commit using semantic versioning. Do not manufacture releases, contributors or backdated history. Security reporting follows SECURITY.md.
