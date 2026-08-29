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

This count was taken with `git diff --cached --stat` right after `git add -A`,
before this document existed — a file cannot count its own lines before it has
been written. It therefore excludes `docs/PROMOTION.md`'s own ~67 lines. The
diffstat of the final commit, which does include this file, is larger for that
reason alone: `git show --stat 535fadb` reports **8 files changed, 127
insertions(+), 5 deletions(-)**. Nothing was excluded or reworked between the
two counts; the second one simply includes the document you are reading.

## Honest reading

Of the 60 insertions and 5 deletions, the moved file itself contributes **zero**
lines changed — git recorded it as a pure rename, and the component body did not
need a single edit to compile or behave identically in its new home. The rest of
the diff is new code, not adaptation: 42 of the insertions are the new
`tests/promotion.test.tsx` file (the measurement scaffolding itself). The
remaining 18 insertions (60 − 42) are, by insertion count alone per
`git show --numstat`: 6 in `apps/core/app/actions.ts` for `markReviewed`, 9 in
`apps/core/app/page.tsx` to import the badge, render it, and add the "Mark
reviewed" button/form, 1 in `apps/experiment/app/page.tsx` for the new import
line, 1 export line in `packages/ui/src/index.ts`, and 1 in
`tests/project-health.test.tsx` for its updated import (6+9+1+1+1 = 18). The
5 deletions sit alongside these as the lines each import edit replaced (2 in
the core page, 2 in the experiment page, 1 in the test file) and are not
double-counted in the 18. The component body did not change at all — not a
single line of `project-health.tsx` was touched. What did not transfer is
exactly the part that was never meant to: privileged database access. Core had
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

The specimen itself was also favourable, and that should be said plainly rather
than left for a skeptical reader to notice. `project-health.tsx` is a pure
function (`healthOf`) plus a stateless presentational component: one `Project`
prop in, a label out, no hooks, no client state, no route awareness, no data
fetching of its own — the data arrives already loaded by whichever app renders
it. That is close to the best case for a zero-change move, not a representative
one. A component that held its own state, reached into a router, or fetched its
own data would have had real surface area to renegotiate crossing from a
low-trust app into a high-trust one — state lifted or re-owned, effects
re-audited, data access re-pointed at `@repo/db-core` instead of whatever the
sandbox was allowed to touch. None of that was exercised here. Read this
measurement as a floor on promotion cost, not a typical case: it shows what the
pattern costs when the component brings nothing but its own logic and markup,
and says nothing yet about what it costs when a component brings state or a
data dependency along with it.
