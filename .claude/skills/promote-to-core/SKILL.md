---
name: promote-to-core
description: Use when a feature built in apps/experiment is ready to move into the high-trust core app. Moves the component into the shared package, adds any privileged write path, and records the measured diff.
---

# Promoting a feature to core

The claim this pattern makes is that promotion is refinement, not
reconstruction. Each promotion either supports that claim or falsifies it, so
measure it honestly. `docs/PROMOTION.md` already records one worked example —
the `ProjectHealthBadge` / `healthOf` promotion moved with a measured **zero
body changes** to the component itself. Use that entry as the template for
both the steps below and for how to write up the next one.

## Steps

All paths below and the commands in steps 4–5 are relative to `example/`, the
workspace root — run them from there.

1. **Move the file, do not rewrite it.**
   `git mv apps/experiment/components/<feature>.tsx packages/ui/src/<feature>.tsx`
   Export it from `packages/ui/src/index.ts`. Update the experiment app's import
   to `@repo/ui`.

   If the body needs editing to survive the move, that is a finding. Record what
   changed and why — it points at a leak in the shared packages.

2. **Update the tests' imports** to `@repo/ui`, and run them. They should pass
   without modification. If they do not, the component was depending on
   something app-local.

3. **Add the write half in `apps/core`.** This is the part the sandbox had no
   privilege to build. Use `coreDb` from `@repo/db-core`, add a server action in
   `apps/core/app/actions.ts`, and test it against the real database.

4. **Measure.**
   ```bash
   git add -A && git diff --cached --stat | tail -n 1
   ```
   Append the real numbers to `docs/PROMOTION.md`, with a short honest reading:
   how much was the move, how much was new code, and what did not transfer.
   **Do not invent or round these numbers.** A large diff is a real result about
   the pattern and is more useful reported than hidden.

5. **Verify the boundary still holds.** `pnpm test` — `boundary`,
   `defense-in-depth`, and `isolation` must all still pass. Promotion must never
   involve granting the experiment role anything.

## Done means

- The component lives in `packages/ui` and both apps import it from there.
- `apps/experiment` no longer contains it.
- `docs/PROMOTION.md` has a measured diffstat, not an estimate.
- The full test suite passes.
