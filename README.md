# The Permissioned Sandbox

A monorepo where a low-trust "experiment" app shares the design system, types,
and database of a high-trust "core" app — and is architecturally incapable of
writing to it.

Companion implementation to *The Prototype Wall*.

## What this is

Two Next.js apps under one domain. `apps/core` is high trust and has full CRUD.
`apps/experiment` is the sandbox: it renders the same components against the
same live data and cannot write, because the credential it holds has no
privilege to.

```
localhost:3000/            core        core_user         read/write
localhost:3000/experiment  experiment  experiment_user   read only
                                │
                                └─▶ same Postgres, same tables
```

The boundary is not a code review rule, a middleware check, or a convention. It
is `GRANT` and `ROW LEVEL SECURITY` in
`example/db/migrations/0003_roles_grants_rls.sql`.

## Prerequisites

Node >= 24, pnpm >= 11, and Docker. Nothing else — no vendor CLI, no ORM.

## Install and run

The working implementation lives under `example/`. **Every command below —
here and for the rest of this document — runs from inside `example/`, not the
repository root. `cd example` before running anything.**

```bash
git clone <repo> && cd <repo> && cd example
pnpm install
pnpm db:start                          # docker compose up --wait, then apply migrations + seed
cp apps/core/.env.local.example       apps/core/.env.local
cp apps/experiment/.env.local.example apps/experiment/.env.local
pnpm dev                               # core :3000, experiment :3001
```

Open `http://localhost:3000` — create, rename, delete a project. It works.

Open `http://localhost:3000/experiment` — same projects, same cards. Press any
button in the escalation panel. It does not work, and the panel shows exactly why.

## Verifying the boundary

```bash
pnpm test
```

86/86 pass (16 test files, including this README's own five). What each suite proves:

| Suite | What it proves |
|---|---|
| `boundary` | `core_user` has full CRUD; `experiment_user` is refused on `UPDATE`, `DELETE`, `INSERT`, `DROP TABLE`, self-`GRANT`, reading `project_secrets`, and reading `internal_cost` |
| `defense-in-depth` | with a write grant deliberately restored, RLS still refuses — and vice versa |
| `isolation` | `apps/experiment` cannot resolve `@repo/db-core` |
| `promotion` | the promoted component behaves identically in both apps |

Do not take the suite's word for it. Reproduce it directly, against the same
database the tests use:

```bash
psql 'postgresql://experiment_user:experiment_dev_pw@127.0.0.1:54322/postgres' \
  -c "update projects set name='pwned';"
```

```
ERROR:  permission denied for table projects
```

## How the boundary works

Three locks. Only the third is load-bearing.

**Lock 1 — package resolution.** `@repo/db-core` and `@repo/db-readonly` are
separate packages, not subpaths of one. `apps/experiment` does not declare the
former, and pnpm does not hoist, so importing it is a build failure. This is
ergonomics: a fast, obvious error. It is not security.

**Lock 2 — environment.** `CORE_DATABASE_URL` is never set in the experiment
app's environment. Separate processes, separate `.env.local`, separate deploy target.

**Lock 3 — Postgres.** This is the actual boundary, verbatim:

```sql
-- ---------------------------------------------------------------
-- Roles are cluster-scoped: `pnpm db:reset` drops and recreates the
-- `public` schema but leaves roles standing, and applying these
-- migrations forward against any already-provisioned cluster finds them
-- already present. Either way an unguarded CREATE ROLE would abort with
-- `role "core_user" already exists`, so every create sits inside a
-- DO $$ ... IF NOT EXISTS $$ block.
-- Passwords are development-only; production supplies them from a
-- secrets manager and never stores them in a migration.
-- ---------------------------------------------------------------
do $$
begin
  if not exists (select from pg_roles where rolname = 'app_owner') then
    create role app_owner nologin;
  end if;

  if not exists (select from pg_roles where rolname = 'core_user') then
    create role core_user login password 'core_dev_pw';
  else
    alter role core_user login password 'core_dev_pw';
  end if;

  if not exists (select from pg_roles where rolname = 'experiment_user') then
    create role experiment_user login password 'experiment_dev_pw';
  else
    alter role experiment_user login password 'experiment_dev_pw';
  end if;
end
$$;

-- The role applying this migration (e.g. `postgres`) needs to be able to
-- SET ROLE to app_owner in order to reassign table ownership below. Since
-- Postgres 16, a CREATEROLE (non-superuser) grantor's implicit membership
-- in a role it creates does NOT include INHERIT or SET by default, so this
-- must be requested explicitly. This does not weaken the boundary: it
-- grants app_owner membership only to the privileged role running
-- migrations, never to core_user or experiment_user.
--
-- Note: `grant app_owner to current_user [with set true];` — using the
-- current_user/session_user keyword directly as a GRANT ROLE target —
-- reproducibly segfaults the Postgres 17.6 server in this local development
-- image (signal 11, confirmed via docker logs). Resolving it to a plain
-- identifier through dynamic SQL first avoids that parser path entirely.
do $$
begin
  execute format('grant app_owner to %I', current_user);
end
$$;

-- ---------------------------------------------------------------
-- Schema access. Default-deny: revoke from PUBLIC, then grant USAGE
-- only. Neither app role receives CREATE, so neither can add tables.
-- ---------------------------------------------------------------
revoke all on schema public from public;
grant usage on schema public to core_user, experiment_user;
grant all   on schema public to app_owner;

-- ---------------------------------------------------------------
-- Ownership. app_owner owns the tables and never logs in.
-- Owning role would bypass RLS and could re-grant to itself, so
-- neither application role may own anything.
-- ---------------------------------------------------------------
alter table public.projects        owner to app_owner;
alter table public.project_secrets owner to app_owner;

-- ---------------------------------------------------------------
-- Layer 1: GRANTS. Denies loudly, for every verb.
-- ---------------------------------------------------------------
revoke all on public.projects        from core_user, experiment_user;
revoke all on public.project_secrets from core_user, experiment_user;

grant select, insert, update, delete on public.projects        to core_user;
grant select, insert, update, delete on public.project_secrets to core_user;

-- Column-scoped: internal_cost is invisible to the sandbox, and so
-- `select *` fails. No view is needed to hide a column.
grant select (id, name, description, created_at, updated_at)
  on public.projects to experiment_user;
-- project_secrets: no grant at all.
--
-- Note: on some managed Postgres platforms, additional default roles hold
-- residual Dxtm (TRUNCATE, REFERENCES, TRIGGER, MAINTAIN) ACL entries on
-- tables from how the platform provisions new tables. This migration does
-- not attempt to enumerate or revoke those: doing so would mean naming
-- platform-specific roles in a migration the spec requires to stay
-- portable to any Postgres 15+. No data path exists here regardless — none
-- of those roles holds SELECT, and none can log in.

-- ---------------------------------------------------------------
-- Layer 2: RLS. Independent of the grants above — it holds even if
-- someone later adds a write grant by mistake. See Task 4.
-- FORCE subjects the owner to policy as well.
--
-- Note: FORCE RLS plus no policy for app_owner means app_owner itself can
-- read and write neither table. That's intended, and is currently harmless
-- only because migrations here run as `postgres`, which has
-- rolbypassrls=t. Any future data migration run under a non-BYPASSRLS role
-- would silently affect zero rows rather than erroring — worth remembering
-- before writing one.
-- ---------------------------------------------------------------
alter table public.projects enable row level security;
alter table public.projects force  row level security;

create policy core_all on public.projects
  for all to core_user using (true) with check (true);

create policy exp_read on public.projects
  for select to experiment_user using (true);
-- Deliberately no insert/update/delete policy for experiment_user.

alter table public.project_secrets enable row level security;
alter table public.project_secrets force  row level security;

create policy secrets_core_all on public.project_secrets
  for all to core_user using (true) with check (true);

-- Postgres already denies both app roles on any future table; these
-- clauses make that explicit and survive a later blanket grant.
alter default privileges for role app_owner in schema public
  revoke all on tables from core_user, experiment_user;

-- ---------------------------------------------------------------
-- Future tables created directly by the migrating role also default
-- to no access for either app role.
-- ---------------------------------------------------------------
alter default privileges for role postgres in schema public
  revoke all on tables from core_user, experiment_user;
```

Four points beneath it, in case any are skimmed past:

- `app_owner` owns the tables and never logs in. **Never make `core_user` the
  owner** — owners bypass RLS and can re-grant to themselves.
- `experiment_user`'s grant is column-scoped, so `internal_cost` is invisible and
  `SELECT *` fails. No view is needed to hide a column.
- `project_secrets` has no grant at all, demonstrating that the default for a
  table nobody remembered to lock down is denial.
- RLS sits underneath as an independent layer: no permissive write policy exists
  for `experiment_user`, so writes are refused even if a grant is added by mistake.

### Why not middleware?

The obvious alternative is one database user plus middleware that blocks
non-`GET` requests originating from the experiment context. It does not work:
the middleware is application code, and the experiment app can import a database
client directly, in which case the middleware never runs. It cannot survive its
own threat model. Middleware is a reasonable second layer over a database
boundary; it is not a substitute for one.

### Two behaviours that will surprise you

**Both layers return SQLSTATE `42501`.** They are distinguishable only by message:
`permission denied for table projects` (grant) versus
`new row violates row-level security policy` (RLS). Code that identifies the
layer must match the message. `classifyDenial()` in `@repo/db` does this.

**RLS blocks `UPDATE` and `DELETE` silently.** With no permissive policy the
rows are invisible to modify, so the statement succeeds against nothing:
**0 rows affected, no error raised**. Only `INSERT` raises, through
`WITH CHECK`. Grants, by contrast, raise for every verb.

This matters. A boundary built on RLS alone gives you a silent no-op, not an
error — and code that checks only for a thrown exception will report it as
success. That is why this repo uses grants as the primary layer and RLS as the
backstop, rather than the other way round: grants fail loud on every verb, so
whichever layer is primary determines whether a mistaken write is caught
immediately or has to be noticed by its absence of effect.

### Why not Prisma, or any ORM

Considered and rejected. Two concrete reasons, not a stylistic preference:

- An ORM wraps the driver's error and normalizes it into its own exception
  type. The escalation panel in `apps/experiment` exists specifically to show
  the raw SQLSTATE and message Postgres returned — `42501`,
  `permission denied for table projects` — and an ORM's wrapping is exactly
  the layer that information would have to survive.
- Prisma's default queries select every column the schema maps, which fails
  outright against a column-scoped grant like `experiment_user`'s (no
  `internal_cost`). And `prisma migrate` requires a shadow database created
  with `CREATE` privileges — which `0003_roles_grants_rls.sql` revokes from
  both application roles by design.

Migrations here are plain SQL files in `example/db/migrations/`, applied in
order by `example/scripts/db-apply.sh` via `psql`. No schema DSL stands
between you and the grants you are reading above.

## Adapting this to your stack

The pattern reduces to one invariant: **two deploy units, two database
credentials, and no path by which the experiment unit obtains the core
credential.** Everything below restates that in one platform's vocabulary.

### Vercel
Two projects, distinct root directories (`apps/core`, `apps/experiment`), with
`EXPERIMENT_ZONE_URL` on the core project pointing at the experiment deployment.
Per-project environment variables; `CORE_DATABASE_URL` is created only on the core
project. **Watch for:** preview deployments inherit environment variables from
their project, so the experiment project must be its own project, never a branch
or fork of the core one.

### AWS
Two ECS services (or two Lambda functions) behind one ALB or CloudFront
distribution with path-based routing on `/experiment/*`. Each task gets its own
IAM task role, and the boundary is the **resource policy on the secret**: the
experiment task role has no `secretsmanager:GetSecretValue` on the core secret.
Prefer RDS IAM database authentication over static passwords — then the database
credential is an IAM grant and there is no long-lived secret to leak.

### Google Cloud
Two Cloud Run services behind one external HTTPS load balancer with path
matchers. Distinct service accounts. Bind `roles/secretmanager.secretAccessor`
**on the individual secret**, never at project level — granting it project-wide
is the common misconfiguration and silently dissolves the boundary. Cloud SQL IAM
authentication is the equivalent of the RDS note above.

### Kubernetes
Two Deployments, one Ingress with path rules. Put the two Secrets in **separate
namespaces**, each mounted only into its own Pod, with RBAC preventing
cross-namespace reads. A single namespace holding both Secrets is weaker: any
Pod with a broad ServiceAccount can read both. **NetworkPolicy is not the
boundary here** and should not be presented as one — both Pods legitimately reach
the same database; what differs is who they authenticate as.

### Docker Compose
Two app services, a reverse proxy path-routing `/experiment`, separate `env_file` per
service. The repo already ships `docker-compose.yml` for the database itself; extending
it to run both apps is the fallback for anyone without cloud infrastructure.

### Connection pooling
Safe here: each app holds its own credential and never issues `SET ROLE`, so
transaction-mode pooling (PgBouncer, RDS Proxy, or a managed equivalent) has nothing
to leak between requests. **If you adapt this to switch roles per request within
a shared pool, that analysis no longer holds** — you need session-mode pooling or
separate pools per role.

### What these mechanisms are, and are not

None of the platform mechanisms above are the security boundary. They are
credential delivery, not the security boundary: mechanisms that keep the
wrong credential from reaching the experiment unit, nothing more. The
distinction matters:

- The database grants defend against **application-layer mistakes** — a
  vibe-coded feature issuing an `UPDATE`, a bad query, a careless migration.
  Against those they are absolute, and no amount of agent misbehaviour gets past them.
- They do **not** defend against **credential disclosure**. If
  `CORE_DATABASE_URL` ever reaches the experiment deploy unit, the boundary is
  gone and RLS does not help, because the connection is `core_user`.

So this is not defense in depth against a leaked credential. It is a hard
boundary against the failure mode that actually recurs in day-to-day
prototyping, plus platform controls that keep the credential where it belongs.
Claiming more than that would be dishonest.

### A configuration trap worth naming: `EXPERIMENT_ZONE_URL`

`example/apps/core/next.config.ts` falls back to `http://127.0.0.1:3001` when
`EXPERIMENT_ZONE_URL` is unset:

```ts
const experimentZone = process.env.EXPERIMENT_ZONE_URL ?? 'http://127.0.0.1:3001'
```

That default is convenient locally and dangerous once deployed. If you deploy
core and forget to set `EXPERIMENT_ZONE_URL` to the real experiment deployment
URL, core still builds and serves — it just rewrites `/experiment` to a
loopback address nothing is listening on in that environment. The result is
not a startup error; it is a working core shell with a broken `/experiment`
that fails quietly. If you adapt this, make the equivalent variable required
with no fallback in any environment other than local dev.

## Promotion

The one promotion done in this repo so far — `project-health.tsx`, moved from
`apps/experiment/components/` to `packages/ui/src/` — is recorded in full in
[`docs/PROMOTION.md`](./docs/PROMOTION.md). Summary:

**What moved.** `project-health.tsx` moved with no changes to its body. `git mv`
recorded it as a 100% rename, zero added/removed lines in the file itself.

**What was added.** The write half, `markReviewed` in `apps/core/app/actions.ts`,
connecting as `core_user` via `@repo/db-core`. The sandbox could not have
written this — it has no access to `@repo/db-core` — and that is the point:
what the sandbox produced was the part that did not need privilege, and the
part that required the trust boundary was written directly in core.

**Measured diff.** Taken with `git diff --cached --stat` right after
`git add -A`, before `docs/PROMOTION.md` existed to count its own lines:

```
7 files changed, 60 insertions(+), 5 deletions(-)
```

Two caveats the document is explicit about, and this README repeats rather
than smooths over:

1. That 60-insertion count **excludes `docs/PROMOTION.md`'s own lines**,
   because the file could not count itself before it existed. The diffstat of
   the final commit, which does include the document, is larger for that
   reason alone: `git show --stat 535fadb` reports **8 files changed, 127
   insertions(+), 5 deletions(-)**. Nothing was reworked between the two
   counts — the second one simply includes the document you are reading.
2. The specimen was structurally favourable. `project-health.tsx` is a pure
   function plus a stateless, hookless presentational component — no client
   state, no router access, no data fetching of its own. That is close to the
   best case for a zero-change move, not a representative one. A component
   carrying its own state or a data dependency would have real surface area to
   renegotiate crossing from a low-trust app into a high-trust one, and this
   measurement says nothing about what that costs.

For the procedure to follow on the next promotion, see
[`.claude/skills/promote-to-core/SKILL.md`](./.claude/skills/promote-to-core/SKILL.md).

## Working on this with AI agents

`AGENTS.md` (portable, read by Codex/Cursor/Copilot) and `CLAUDE.md` (defers to
it) describe the two tiers. Each app has its own scoped `AGENTS.md`. Two skills
live in `.claude/skills/`: `experiment-feature` and `promote-to-core`.

These files are not enforcement either. An agent that ignores them writes code
that fails against Postgres. That is the property that makes the sandbox usable
for AI-assisted building: correctness does not depend on the agent's compliance.

## The database: why `/docker-entrypoint-initdb.d` is deliberately unused

`docker-compose.yml` runs stock `postgres:17-alpine` — no vendor tooling, no
Supabase CLI, no ORM, the same image anyone can pull. It defines a healthcheck
(`pg_isready`), a named volume (`pgdata`) for durability across restarts, and
maps the container's `5432` to host port `54322` so it never collides with a
system Postgres:

```yaml
services:
  db:
    image: postgres:17-alpine
    ports:
      - "54322:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres -d postgres"]
```

`pnpm db:start` runs `docker compose up -d --wait`, so it blocks until that
healthcheck passes, then runs `pnpm db:apply` (`example/scripts/db-apply.sh`),
which applies every file in `example/db/migrations/` in order via `psql`, then
`example/db/seed.sql`.

The official Postgres image also supports `/docker-entrypoint-initdb.d`:
scripts dropped there run automatically on container start. This repo does not
use it, on purpose. Two properties of that mechanism make it the wrong choice
here:

- It runs **only on the first boot of an empty data volume** — never again
  once the volume has data. `pnpm db:reset` is supposed to mean "drop and
  recreate the schema, keep the container and volume." If migrations lived in
  `/docker-entrypoint-initdb.d`, `db:reset` could only mean "destroy the volume
  and let the entrypoint re-run" — i.e. destroy the container's data to get a
  clean schema, which is a much heavier and slower operation, and indistinguishable
  from `pnpm db:nuke`.
- It **does not recurse into subdirectories**, so a `db/migrations/0001_x.sql`,
  `0002_y.sql` layout (`example/db/migrations/` here) would need to be
  flattened or symlinked into the mounted directory to be picked up at all,
  coupling migration layout to the container entrypoint's constraints.

Applying migrations from the host via `psql` instead —
`example/scripts/db-apply.sh` and `example/scripts/db-reset.sh` — decouples
"get a schema" from "boot a container,"
which is what lets `db:reset` be fast and `db:nuke` be the only destructive
option:

```bash
pnpm db:start   # docker compose up -d --wait && pnpm db:apply
pnpm db:stop    # docker compose down (keeps the volume)
pnpm db:apply   # (re-)apply migrations + seed against a running database
pnpm db:reset   # drop and recreate the public schema, then db:apply
pnpm db:nuke    # docker compose down -v — also destroys the volume
```

## Limitations

- **No authentication.** `projects` is a single shared dataset; policies key
  purely off database role. Real multi-tenancy adds `auth.uid()`-style predicates
  and changes the RLS design.
- **No audit logging.** Denied attempts are shown in the UI, not recorded.
- **No secret rotation.** Development passwords are in a migration. Production
  supplies them from a secrets manager.
- **Credential disclosure defeats it**, as described above.
- **Read-only means read-only.** A sandbox feature needing its own writable
  scratch table needs a schema `experiment_user` owns — a design not explored here.
