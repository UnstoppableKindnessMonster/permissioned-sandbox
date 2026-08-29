# apps/core — the high-trust tier

This app connects as `core_user` through `@repo/db-core` and has full DML on
`projects`. Changes here can corrupt production data. Normal engineering rigor
applies: tests first, review, no speculative schema changes.

## Rules

- Use `@repo/db-core` → `coreDb`. Never construct a `postgres()` client directly;
  `connect()` in `@repo/db` exists for that and reads the URL from one place.
- Do not add `@repo/db-readonly` to this app. The two clients are separate
  packages so that neither app can reach the other's credential, and
  `tests/isolation.test.ts` asserts it.
- Schema changes go in `db/migrations/` as numbered plain SQL, applied by
  `scripts/db-apply.sh` (via `pnpm db:apply`, or `pnpm db:start` which also
  brings up the Docker Compose Postgres). Anything touching roles, grants, or
  policies changes the security boundary — say so in the commit message and
  expect it to be reviewed as a security change.
- New shared components belong in `@repo/ui`, not in `apps/core/app/`. The
  experiment tier needs them too.

## Promoting a feature from the sandbox

See `.claude/skills/promote-to-core/SKILL.md` at the repository root (one level
above this workspace). The short version: move the component to `@repo/ui`
unchanged, add the write half here, and record the diffstat in the repository
root's `docs/PROMOTION.md`.
