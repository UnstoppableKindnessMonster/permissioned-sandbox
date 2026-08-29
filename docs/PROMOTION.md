# Promotion: Project Health, experiment → core

## What moved

`project-health.tsx` moved from `apps/experiment/components/` to `packages/ui/src/`
with **no changes to its body**. It was written against `@repo/types`' `Project` and
the shared Tailwind theme (the `accent`, `danger-soft`, and `ink` tokens it uses were
already defined at the workspace level) from the start, so there was nothing to adapt.
`git mv` recorded the move as a 100% rename with zero added/removed lines in the file
itself.

## What was added

The write half — `markReviewed` in `apps/core/app/actions.ts`, connecting as
`core_user` via `coreDb` from `@repo/db-core`. The sandbox could not have written
this action (it has no access to `@repo/db-core`), and that is the point: what it
produced was the part that did not need privilege — the read-only health
calculation and its display — while the part that required a trust boundary
(mutating `projects.updated_at`) was written directly in core, where it belongs.

## Measured diff

```
$ git add -A
$ git diff --cached --stat | tail -n 1
 7 files changed, 60 insertions(+), 5 deletions(-)
```

Full per-file stat:

```
 apps/core/app/actions.ts                           |  6 ++++
 apps/core/app/page.tsx                             | 11 ++++--
 apps/experiment/app/page.tsx                       |  3 +-
 packages/ui/src/index.ts                           |  1 +
 .../ui/src}/project-health.tsx                     |  0
 tests/project-health.test.tsx                      |  2 +-
 tests/promotion.test.tsx                           | 42 ++++++++++++++++++++++
 7 files changed, 60 insertions(+), 5 deletions(-)
```

## Honest reading

Of the 60 insertions and 5 deletions, the moved file itself contributes **zero**
lines changed — git recorded it as a pure rename, and the component body did not
need a single edit to compile or behave identically in its new home. The rest of
the diff is new code, not adaptation: 42 of the insertions are the new
`tests/promotion.test.tsx` file (the measurement scaffolding itself), and the
remaining ~18 lines split between wiring up the two import sites (3 lines in the
experiment page, 1 export line in `packages/ui/src/index.ts`, 1 line changed in
`tests/project-health.test.tsx`) and the genuinely new write path in core (6 lines
for `markReviewed`, 11 lines in `apps/core/app/page.tsx` to import the badge, render
it, and add the "Mark reviewed" button/form). The component body did not change at
all — not a single line of `project-health.tsx` was touched. What did not transfer
is exactly the part that was never meant to: privileged database access. Core had
to write `markReviewed` from scratch because the sandbox has no path to
`@repo/db-core`; that omission is the entire thesis of the project, not a gap in
the pattern.

It is also worth being honest about why this promotion was so clean. `packages/ui`
was built out first and generously, with a full semantic token palette (`accent`,
`danger`, `muted`) already in place. The sandbox feature therefore hit zero styling
friction — it had real shared tokens to reach for from day one. A real first cut
sometimes reaches for an app-local colour and needs a follow-up pass before it can
move. That is a precondition of the pattern working, not a free result of it: the
promotion was cheap here because the design system had already paid the cost of
being generic, not because promotion is intrinsically free.
