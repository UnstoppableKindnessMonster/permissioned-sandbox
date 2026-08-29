# Working in this repository

This monorepo has two trust tiers. Which tier you are in determines what you
are able to do — not by convention, but by the database credential the app you
are editing holds.

| | `apps/core` | `apps/experiment` |
|---|---|---|
| Trust | high | low |
| Database role | `core_user` | `experiment_user` |
| Database client | `@repo/db-core` | `@repo/db-readonly` |
| Can write to `projects` | yes | **no** |
| Can read `internal_cost` | yes | no — no column grant |
| Can read `project_secrets` | yes | no — no grant at all |

The working implementation lives under `example/`. Read the `AGENTS.md` inside
whichever app you are editing (`example/apps/core/AGENTS.md` or
`example/apps/experiment/AGENTS.md`). It is more specific than this file and
takes precedence.

## This file is not a security boundary

Nothing here is enforcement. If you ignore every rule in this document and
write `UPDATE` statements throughout the experiment app, the code will still
fail — because `experiment_user` has no privilege to perform them, and Postgres
refuses regardless of what any instruction file says.

That is deliberate. The pattern is designed so that correct behaviour does not
depend on an agent's compliance. These files exist to make the right thing
obvious and the wrong thing fail early, not to be trusted.

The real boundary is `example/db/migrations/0003_roles_grants_rls.sql`.

## Repository conventions

- The implementation is a pnpm workspace + Turborepo monorepo under `example/`.
  There is no root `package.json` — `cd example` before running any `pnpm` command.
  Install with `pnpm install` from `example/`.
- Shared code lives in `example/packages/`. Prefer extending `@repo/ui` and
  `@repo/types` over adding app-local components — it is what makes promotion cheap.
- Tests are Vitest, at the workspace root in `example/tests/`, and run against a real
  local Postgres (stock `postgres:17-alpine` via `docker compose`, no vendor tooling
  and no ORM). From `example/`, run `pnpm db:start` before `pnpm test`.
- Never add a `CREATE ROLE` outside a `DO $$ ... IF NOT EXISTS $$` block. Roles are
  cluster-scoped: `pnpm db:reset` drops the `public` schema but leaves roles standing.
- Never make `core_user` the owner of a table. Owners bypass RLS.
- Do not add an ORM (Prisma or otherwise). It was tried and rejected: an ORM
  wraps Postgres errors, and the escalation panel needs the raw SQLSTATE to
  display what actually happened at the database.
