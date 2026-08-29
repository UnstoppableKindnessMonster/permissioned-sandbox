# Prompt: Part 2 of "The Prototype Wall"

Paste everything below into your Substack writing agent. It contains only facts verified
against the working repository — every number was measured, not estimated.

---

## The assignment

Write **Part 2** of the series that began with *The Prototype Wall* (published 2026-08-25).
Part 1 argued the problem to a CPO/PM audience. **Part 2 is for engineers** — the people who
will decide whether this pattern is worth adopting. Part 3 will cover security, SOC2, and the
path to production, so leave those threads alone.

Part 1 promised: "A technical implementation (Monorepos, MFEs, and permissioning)."

## Voice

Match Part 1: plain declarative sentences, short paragraphs, first person plural for the
company ("we"). No bullet-heavy listicle structure — prose that argues. Admit tradeoffs
directly rather than hedging them. Where Part 1 was conceptual, Part 2 should be concrete and
willing to show error messages.

## What was actually built

A Turborepo monorepo, working end to end, 77 passing tests across 14 files.

- `apps/core` — high trust, full CRUD, connects as the Postgres role `core_user`
- `apps/experiment` — the sandbox, connects as `experiment_user`, served at `/experiment`
  under the core app's own domain via Next.js multi-zone rewrites (framework-native, no
  host-specific package, so it ports anywhere Node runs)
- `packages/ui`, `packages/types` — the shared design system and type definitions both apps
  build against
- `packages/db`, `packages/db-core`, `packages/db-readonly` — the data layer, split three ways

Stack: Next.js 16, React 19, TypeScript 5.9, Tailwind v4, `postgres.js`, Vitest 4, stock
`postgres:17-alpine` under Docker Compose.

## The correction to make from Part 1

Part 1 described giving the experiment layer "read-only views of your real data." **Views are
not what does the work, and Part 2 should say so.** The `GRANT` is the enforcement. A view over
the table needs the same grant discipline underneath and adds an indirection that hides where
enforcement actually lives. The one thing views offer — hiding a column — Postgres does
natively:

```sql
GRANT SELECT (id, name, description, created_at, updated_at) ON projects TO experiment_user;
```

`projects` has an `internal_cost` column the sandbox holds no grant on. The consequence is
worth showing: `SELECT *` **fails** from the sandbox, because `*` expands to include a column
it cannot see. Column hiding falls out of the same mechanism that enforces the write boundary,
with no view in the path.

## The architecture: three locks, one of which matters

**Lock 1 — package resolution.** `@repo/db-core` and `@repo/db-readonly` are separate packages,
not subpaths of one. `apps/experiment` does not declare the privileged one, and pnpm does not
hoist, so importing it is a build failure:

```
app/actions.ts(3,24): error TS2307: Cannot find module '@repo/db-core'
```

This is ergonomics, not security.

**Lock 2 — environment.** `CORE_DATABASE_URL` is never set in the experiment app's environment.
Separate processes, separate deploy units.

**Lock 3 — Postgres.** The one that actually holds. Worth showing the migration nearly in full,
with three points called out:

- `app_owner` (NOLOGIN) owns the tables — deliberately **not** `core_user`. Table owners bypass
  RLS and can re-grant privileges to themselves. Making the app role the owner would silently
  defeat both layers.
- `experiment_user`'s grant is column-scoped, as above.
- `project_secrets` receives no grant at all, demonstrating that the default for a table nobody
  remembered to lock down is denial rather than exposure.

## Two Postgres behaviours that changed the design

These are the most useful things in the piece for a working engineer, and both were discovered
by building it rather than reading about it.

**1. Both enforcement layers return SQLSTATE `42501`.** The code cannot tell them apart. Only
the message can: `permission denied for table projects` is the grant; `new row violates
row-level security policy` is RLS. Any code that reports which layer refused must match on
message text.

**2. RLS refuses UPDATE and DELETE *silently*.** With no permissive policy the rows are simply
invisible to modify, so the statement **succeeds against zero rows** and raises nothing. Only
INSERT raises, via `WITH CHECK`.

That second one has a real consequence, and it is the strongest technical argument in the post:
**a boundary built on RLS alone gives you a silent no-op, not an error.** Code that checks only
for a thrown exception would report a blocked write as a success. That is why this design uses
grants as the primary layer and RLS as the backstop, rather than the other way round — grants
raise loudly for every verb.

## The demo

`/experiment` renders the same `ProjectCard` component the core app uses, against the same live
data, plus an escalation panel. Each button hands raw SQL straight to Postgres as
`experiment_user` and displays whatever comes back. There is no application-layer check to
bypass. Seven attempts, all refused:

Rename · Delete all · Insert · Drop the table · Grant itself write · Read `project_secrets` ·
Read `internal_cost`

Plus a free-text SQL box, so a reader can type their own.

Real output, clicked in a browser through the proxy:

```
42501 — permission denied for table projects
experiment_user holds no privilege for this statement.
```

## Proving the two layers are independent

"Defense in depth" is worthless unless each layer holds alone, so there is a test suite that
proves it rather than asserting it. It **grants `INSERT` to `experiment_user` at runtime** —
simulating exactly the misconfiguration a team would eventually make — and shows RLS still
refuses the row. Then it disables RLS and shows the grant still refuses. Both directions,
automated, restoring state on every path.

## The promotion result — report it with its caveats

A "project health" badge was built in the sandbox, then promoted to the core app. Measured, not
estimated:

```
7 files changed, 60 insertions(+), 5 deletions(-)
```

Git recorded the component as a **100% rename with zero lines changed** — byte-identical in its
new home. Of the 60 insertions, 42 are the new test that performs the measurement, and ~17 are
the genuinely new write path in the core app (`markReviewed`, connecting as `core_user`) that
the sandbox had no privilege to build.

**Both caveats belong in the post. Do not upgrade this result.**

1. The quoted count excludes the write-up's own 67 lines, because a self-describing document
   cannot count itself before it exists. The full commit reads 8 files / 127 insertions.
2. **The specimen was favourable.** The component is a pure function plus a stateless
   presentational component — one prop, no hooks, no routing, no data fetching. That is close to
   the best case for zero-change promotion, not a representative one. Something stateful or
   data-fetching would have more to renegotiate. And `packages/ui` had been built out first,
   with a full semantic token palette already in place, so the sandbox feature hit zero styling
   friction.

The honest framing: promotion was cheap **because the design system had already paid the cost of
being generic** — a precondition of the pattern working, not a free result of it. Read the number
as a floor.

What did not transfer is exactly the part that was never meant to: privileged database access.

## The limit to state plainly

This is the paragraph that will earn the most trust, and the easiest one to soft-pedal.

The database grants defend against **application-layer mistakes** — a vibe-coded feature issuing
an `UPDATE`, a careless query, a bad migration. Against those they are absolute, and no amount of
agent misbehaviour gets past them.

They do **not** defend against **credential disclosure**. If `CORE_DATABASE_URL` ever reaches the
experiment deploy unit, the boundary is gone and RLS does not help, because the connection is
`core_user`.

So this is not defense in depth against a leaked credential. It is a hard boundary against the
failure mode that actually recurs in day-to-day prototyping, plus platform controls (IAM
policies, per-namespace Secrets, per-project environment variables) that keep the credential
where it belongs. Those controls are credential *delivery*, not a second security layer.
Claiming more would be dishonest.

## The AI angle — the reason this works for vibe coding

The repo ships `AGENTS.md`, `CLAUDE.md`, per-app scoped instructions, and two skills, so Claude
Code, Cursor, and Codex all get told which tier they are working in.

**Those files are not enforcement, and each one says so in its own text.** An agent can ignore
every word and Postgres still refuses the write.

That is the property that makes the sandbox usable for AI-assisted building at all:
**correctness does not depend on the agent's compliance.** A design that relied on agents obeying
their instruction files would not have a boundary — it would have a convention. This is worth a
short section; it is the bridge from Part 1's "vibe coding" framing to something an engineering
team can actually accept.

## Two decisions to explain, because readers will ask

**Why no ORM.** Prisma was considered and rejected. It wraps Postgres errors in its own error
type, and the escalation panel exists to display the unmediated SQLSTATE. Its default queries
also select every mapped column, which fails against the column-scoped grant, and
`prisma migrate` expects a shadow database with CREATE privileges that the security migration
revokes. Raw SQL keeps the reader looking directly at what Postgres did.

**Why no vendor.** The build originally used the Supabase CLI as a container runner. It was
removed for stock Postgres under Docker Compose. The migration cost almost nothing — the SQL was
already vendor-neutral — which is itself the point: the boundary is a property of Postgres, so
the pattern carries to RDS, Cloud SQL, or a container on a laptop unchanged.

## Structure suggestion

Open where Part 1 closed — the wall — then go straight to the mechanism. Show the SQL early;
engineers will trust the piece faster once they see `GRANT` and `FORCE ROW LEVEL SECURITY`.
Put the two surprising Postgres behaviours in the middle, where they read as hard-won rather
than decorative. Close with the honest limits and the promotion number, then hand off to Part 3.

Do not oversell. The strongest version of this piece is the one that names what the pattern
does not do.
