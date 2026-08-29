---
name: experiment-feature
description: Use when building a new feature inside apps/experiment — the low-trust sandbox. Ensures the feature is read-only, uses shared packages, and is shaped to be promoted into the core app later.
---

# Building a feature in the sandbox

## Before you start

Read `example/apps/experiment/AGENTS.md`. The constraint that matters: this app connects
as `experiment_user` and cannot write. Design around that rather than fighting it.

## Steps

1. **Confirm the data you need is readable.** `experiment_user` has `SELECT` on
   `projects (id, name, description, created_at, updated_at)` and nothing else.
   Not `internal_cost`. Not `project_secrets`. If your feature needs a column
   nobody has granted, that is a conversation with whoever owns the schema, not
   something to work around.

2. **Put the component in `example/apps/experiment/components/`.** One file, one
   responsibility. Import only from `@repo/ui` and `@repo/types` — anything
   app-local becomes re-work at promotion time.

3. **Write the test first, in `example/tests/`.** Keeping tests at the workspace
   root means they travel with the component when it moves to `packages/ui`.

4. **If the feature needs a write, stop and split it.** Build the read half
   here. Write down what the write half needs — table, columns, the shape of the
   action. Core implements it during promotion. Do not add a write path here
   "to be replaced later"; it cannot run, and it will mislead the next reader.

5. **Check denials correctly.** A blocked `UPDATE` may return zero rows rather
   than throwing. Use `classifyDenial(message, rowsAffected)` from `@repo/db`.

6. **Verify.** From `example/`: `pnpm db:start && pnpm test`, then `pnpm dev`
   and look at `http://localhost:3000/experiment`.

## Done means

- The component renders with real data at `/experiment`.
- Its test passes.
- It imports nothing that `packages/ui` could not import.
