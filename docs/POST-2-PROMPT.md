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

A Turborepo monorepo, working end to end, **95 passing tests** across 17 files, 41 commits.

The repository is laid out for a reader: documentation at the root, the working implementation
under `example/`, and an installable skill under `skill/`.

- `apps/core` — high trust, full CRUD, connects as the Postgres role `core_user`
- `apps/experiment` — the sandbox, connects as `experiment_user`, served at `/experiment`
  under the core app's own domain via Next.js multi-zone rewrites (framework-native, no
  host-specific package, so it ports anywhere Node runs)
- `packages/ui`, `packages/types` — the shared design system and type definitions both apps
  build against
- `packages/db`, `packages/db-core`, `packages/db-readonly` — the data layer, split three ways

Stack: Next.js 16, React 19, TypeScript 5.9, Tailwind v4, `postgres.js`, Vitest 4, stock
`postgres:17-alpine` under Docker Compose.

## The claim underneath the implementation — state this early

The piece should make one thing explicit before the reader gets deep into SQL, because
otherwise they will file this as "a Postgres trick" and stop:

> The boundary is a property of the **data layer**, not of Postgres. The invariant is two deploy
> units, two credentials, and no path by which the low-trust unit obtains the high-trust one.

Postgres `GRANT` plus row-level security is one implementation of that sentence. MySQL column
grants are another. So are SQL Server row-level security, MongoDB read-only roles, DynamoDB IAM
fine-grained access, BigQuery and Snowflake column policies, and — when the sandbox reaches
data only through your own API — a read-only token scope.

This matters for adoption. A reader on DynamoDB should not conclude the pattern is unavailable
to them; they should conclude their enforcement point is an IAM policy instead of a `GRANT`.
The engine-specific parts of this post are worked examples, not the argument.

The corollary is the useful half: **if your data store cannot express a credential that is
structurally unable to write, this pattern cannot be built on it** — and middleware is not a
substitute, for the reason given below. Say that plainly. It is more credible than claiming
universal applicability.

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
by building it rather than reading about it. They are Postgres specifics — but the general
lesson transfers to any engine, so draw it out: **a denial that returns zero rows is
indistinguishable from "no matching data."** Check affected-row counts, not just exceptions.
Every store has some version of this trap.

**1. Three different failures share SQLSTATE `42501`.** The code cannot tell them apart; only
the message can:

- `permission denied for table projects` — the grant layer
- `new row violates row-level security policy` — RLS
- `must be owner of table projects` — DDL, a third case

Any code that reports which layer refused has to match on message text. Worth admitting in the
piece that the third one was missed on the first pass: an early draft of the repo's own
`AGENTS.md` claimed DDL raised the grant message, and it took an adversarial review against a
live database to catch it. That is a small, honest illustration of why the error text matters.

**2. RLS refuses UPDATE and DELETE *silently*.** With no permissive policy the rows are simply
invisible to modify, so the statement **succeeds against zero rows** and raises nothing. Only
INSERT raises, via `WITH CHECK`.

That second one has a real consequence, and it is the strongest technical argument in the post:
**a boundary built on RLS alone gives you a silent no-op, not an error.** Code that checks only
for a thrown exception would report a blocked write as a success. That is why this design uses
grants as the primary layer and RLS as the backstop, rather than the other way round — grants
raise loudly for every verb.

## A detail worth one paragraph

The sandbox deliberately exposes a raw-SQL box, which means a hostile visitor can send anything.
A review caught that `experiment_user` had no statement timeout and the connection pool was
small, so five `pg_sleep` calls could exhaust it. The fix is one line, and it is thematically the
same move as everything else here:

```sql
alter role experiment_user set statement_timeout = '5s';
```

The limit travels with the credential rather than with whoever remembered to check. That is the
whole pattern in miniature, and it is a good place to make the point compactly.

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

## What "we tested it" actually means here

This is worth being concrete about, because "we verified the boundary" is the kind of claim
readers discount by default. A reviewer attacked `experiment_user` directly against the live
database and every one of these was refused by Postgres:

`INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `COPY TO`, data-modifying CTEs
(`WITH ... UPDATE ... RETURNING`), `SELECT ... FOR UPDATE`, `DROP TABLE`, `ALTER TABLE`,
`CREATE INDEX`, `CREATE TABLE`, `CREATE SCHEMA`, self-`GRANT`, `ALTER TABLE ... OWNER TO`,
`DISABLE ROW LEVEL SECURITY`, `CREATE POLICY`, `DROP POLICY`, `ALTER ROLE ... BYPASSRLS`, and
`SET ROLE` to each of the other three roles.

Confidentiality held on every indirect route tried too: direct select, `SELECT *`, `ORDER BY`
and `WHERE` on the ungranted column, correlated subquery, join, system columns, and `COPY`.
`pg_stats` leaks nothing, because that view is guarded on both `has_column_privilege` and
`row_security_active`.

Keep the list — its specificity is the argument. A reader who has been burned by hand-wavy
security claims will recognise the difference.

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

The repo ships `AGENTS.md`, `CLAUDE.md`, and per-app scoped instructions, so Claude Code,
Cursor, and Codex all get told which tier they are working in. It also ships three skills, and
the split between them is worth explaining because it mirrors the architecture:

- **`experiment-feature`** (repo-scoped) — how to build a new feature inside the sandbox: keep it
  read-only, import only from the shared packages, and shape it so it can graduate later.
- **`promote-to-core`** (repo-scoped) — how to graduate a finished feature: move the component to
  the shared package, add the privileged write half in core, and record the measured diff. It
  explicitly instructs the author to report a large diff rather than hide one.
- **`permissioned-sandbox`** (installable, store-agnostic) — the one a reader takes away to apply
  the pattern to their own stack.

The first two teach an agent to work *within* the boundary. The third teaches someone to *build*
one.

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

## The takeaway artifact

The repo ships an installable skill at `skill/permissioned-sandbox/` — instructions someone
drops into their own agent setup to apply this pattern to their own stack. Mention it near the
end; it is the thing a convinced reader does next.

It is deliberately **not** a Postgres tutorial. It leads with the invariant — two deploy units,
two credentials, enforcement in the data layer — and treats Postgres as one implementation
among several, with recipes for MySQL/MariaDB, SQL Server, Oracle, MongoDB, DynamoDB,
Firestore, BigQuery, and Snowflake, plus the case where the sandbox reaches data only through
your own API and the boundary has to be a token scope.

Two things about it are worth a sentence each in the post, because they are the parts that make
it honest rather than promotional:

- **It tells you when the pattern does not apply.** If a data store cannot express a credential
  that is structurally unable to write, this cannot be built on it. SQLite has no meaningful
  in-process credential separation. If your API cannot issue a read-only scope, that is the work
  to do first. A recipe that quietly degrades into a convention is worse than being told it does
  not fit.
- **It names where engines are weaker.** Snowflake masking returns a masked value rather than
  raising. Firestore rules do not apply to the Admin SDK. MySQL has no row-level security, so
  row restriction needs a view and is only as good as the grants beneath it. Uniform enthusiasm
  across every engine would be the tell that nobody checked.

Note plainly which recipes were executed and which were only inspected: the Postgres one was run
against a live database twice, the DynamoDB policy validated as JSON, the rest reviewed but not
executed. Saying so costs nothing and is the difference between a reference and a guess.

## Structure suggestion

Open where Part 1 closed — the wall — then go straight to the mechanism. Show the SQL early;
engineers will trust the piece faster once they see `GRANT` and `FORCE ROW LEVEL SECURITY`.
Put the surprising Postgres behaviours in the middle, where they read as hard-won rather than
decorative. The attack list belongs right after them — it is the evidence that earns the claim.
Close with the honest limits and the promotion number, point at the skill, then hand off to
Part 3.

Do not oversell. The strongest version of this piece is the one that names what the pattern
does not do.
