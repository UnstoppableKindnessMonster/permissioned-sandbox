# apps/experiment — the sandbox

You are in the low-trust tier. Build freely here. You cannot break the core
system from inside this directory, and you do not need to be careful about it.

## What you have

- **Real data**, read-only, through `@repo/db-readonly` → `readonlyDb`.
- **The real design system**, `@repo/ui`. Use these components; do not rebuild them.
- **The real types**, `@repo/types`. Build against `Project`, not an invented shape.

## What you do not have

- `@repo/db-core` is **not installed in this app**. Importing it is a build
  error, not a lint warning. There is no workaround, and you should not look
  for one — the point is that this app cannot hold a privileged connection.
- `internal_cost` on `projects`: no column grant. `SELECT *` fails; select the
  columns you need by name (`id, name, description, created_at, updated_at`).
- `project_secrets`: no grant at all.

## Writes will fail, and how they fail is worth knowing

`experiment_user` holds `SELECT` on five columns of `projects` and nothing else.

- `INSERT`, `UPDATE`, and `DELETE` raise `42501 permission denied for table projects`.
  DDL (e.g. `ALTER TABLE`, `DROP TABLE`) raises `42501 must be owner of table projects` —
  same SQLSTATE, different message, because ownership and grants are separate checks.
- If a grant were ever added by mistake, row-level security still refuses — but
  **`UPDATE` and `DELETE` are refused silently**: no error is raised, the rows
  are simply invisible to modify, and the statement reports **0 rows affected**.
  Only `INSERT` raises, via `WITH CHECK`.

So a write that "succeeds" with 0 rows affected has not succeeded. Use
`classifyDenial(message, rowsAffected)` from `@repo/db` rather than checking for
a thrown error, or you will report a silent block as a success.

## Building a feature here

Write it so it can graduate. That means:
- Components in `apps/experiment/components/`, importing only from `@repo/ui`
  and `@repo/types`. Nothing app-local that core would have to re-implement.
- Read-only. If the feature needs a write, build the read half here and note
  what the write half will need; core adds it during promotion.
- Tests in `tests/`, so they move with the component.

See `.claude/skills/experiment-feature/SKILL.md` at the repository root (one
level above this workspace).

## This file is not a security boundary

Ignoring it changes nothing about what this app can do. Postgres decides that.
