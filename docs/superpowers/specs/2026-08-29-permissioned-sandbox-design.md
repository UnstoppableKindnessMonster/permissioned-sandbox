# The Permissioned Sandbox — Design

**Date:** 2026-08-29
**Status:** Approved
**Context:** Technical companion to "The Prototype Wall" (Part 2 of the series). Audience is engineers.

## Problem

Prototypes built by product builders hit a wall at the boundary of the production codebase. The two available moves are both bad: hand the prototype to an engineer for a rewrite (bottleneck, momentum lost), or merge experimental code into the core app (technical debt).

Both failure modes share a root cause: the architecture is uniformly high-trust. Every deployment path and every database credential assumes the author understands the blast radius of their changes. There is no place to put code that is useful but not yet trusted.

This PoC demonstrates a third option: a low-trust experiment layer that lives inside the real product, uses the real design system and real types, reads real data, and is *architecturally incapable* of writing to it.

## Goals

1. Prove a vibe-coded app can share a codebase, a design system, a type system, and a domain with the core app while being unable to corrupt its data.
2. Prove the denial comes from the database, not from app code that the experiment layer could bypass.
3. Prove the two enforcement layers (grants and RLS) are independent — either alone holds.
4. Prove promotion from experiment to core is refinement, not reconstruction, and measure the diff.

## Non-goals

- User authentication. The `projects` table is a single shared dataset; policies key purely off database role. Auth plumbing would dominate the PoC without changing what it proves.
- Deploying to hosted infrastructure. The repo is structured for Vercel (or any Node host), but the PoC runs and is verified locally.
- A permanent home for experimental code. The experiment layer is a staging ground; the promotion path is part of the design.

## Architecture

### Topology

Single domain. `apps/core` is the host shell. `apps/experiment` mounts at `/experiment` via a Next.js multi-zone rewrite, with `basePath` and `assetPrefix` set so its assets resolve correctly under the prefix.

```
core :3000  ──rewrite /experiment/:path*──▶  experiment :3001
   │                                              │
   │ CORE_DATABASE_URL                            │ EXPERIMENT_DATABASE_URL
   ▼                                              ▼
   └──────────────  Postgres ─────────────────────┘
        core_user (RW)          experiment_user (R)
```

Multi-zone rewrites were chosen over `@vercel/microfrontends` to avoid host lock-in. The routing is framework-native and portable to any Node deployment target.

The two apps are separate processes with separate builds and separate deploy lifecycles. They share source packages at build time and share nothing at runtime.

### Repository layout

```
permissioned-sandbox/
├── turbo.json
├── package.json                  # pnpm workspaces
├── pnpm-workspace.yaml
├── docker-compose.yml            # optional plain-Postgres alternative
├── supabase/
│   ├── config.toml
│   └── migrations/
│       ├── 0001_projects.sql          # incl. internal_cost (hidden from sandbox)
│       ├── 0002_project_secrets.sql
│       └── 0003_roles_grants_rls.sql
├── apps/
│   ├── core/                     # :3000 — host shell, full CRUD
│   │   ├── app/
│   │   │   ├── layout.tsx
│   │   │   ├── page.tsx          # dashboard (server component)
│   │   │   └── actions.ts        # create / update / delete server actions
│   │   ├── next.config.ts        # rewrite /experiment/:path* ; transpilePackages
│   │   └── package.json          # deps: @repo/db, @repo/db-core, @repo/ui, @repo/types
│   └── experiment/               # :3001 — low-trust sandbox
│       ├── app/
│       │   ├── layout.tsx
│       │   ├── page.tsx          # project list + escalation panel
│       │   └── actions.ts        # attack server actions, all expected to fail
│       ├── components/
│       │   └── project-health.tsx    # the feature that gets promoted
│       ├── next.config.ts        # basePath '/experiment', assetPrefix
│       └── package.json          # deps: @repo/db, @repo/db-readonly, @repo/ui, @repo/types
├── packages/
│   ├── db/                       # migrations, table names, query helpers. NO client.
│   ├── db-core/                  # coreDb — reads CORE_DATABASE_URL
│   ├── db-readonly/              # readonlyDb — reads EXPERIMENT_DATABASE_URL
│   ├── types/                    # Project, ProjectInput, DbResult<T>
│   └── ui/                       # Tailwind v4 theme + shared components
├── tests/
│   ├── boundary.test.ts
│   ├── defense-in-depth.test.ts
│   ├── isolation.test.ts
│   └── promotion.test.ts
└── docs/
    └── PROMOTION.md
```

## The permissioning layer

Three locks. Only the third is load-bearing; the first two exist so mistakes surface at build time rather than at runtime.

### Lock 1 — package resolution

The database client is split across three packages rather than exposed as subpaths of one:

| Package | Contents | Consumed by |
|---|---|---|
| `@repo/db` | migrations, table names, shared query helpers. No client. | both apps |
| `@repo/db-core` | `coreDb`, reads `CORE_DATABASE_URL` | core only |
| `@repo/db-readonly` | `readonlyDb`, reads `EXPERIMENT_DATABASE_URL` | experiment only |

`apps/experiment/package.json` does not declare `@repo/db-core`. pnpm does not hoist, so the import is unresolvable — a build failure, not a lint rule that can be disabled inline.

This is ergonomics, not security. It gives a fast, obvious error to someone who reaches for the wrong client.

### Lock 2 — environment

`CORE_DATABASE_URL` is never present in the experiment app's environment. Separate processes, separate `.env.local` files, separate deploy targets. The experiment app cannot construct a privileged connection because it does not hold a privileged credential.

### Lock 3 — Postgres

The layer that actually holds.

Tables are owned by `app_owner`, a `NOLOGIN` role that neither app connects as. This is deliberate: a table's owner bypasses RLS by default and can re-grant privileges to itself. Making `core_user` the owner would silently defeat both layers. Both application roles are mere grantees.

```sql
CREATE ROLE app_owner NOLOGIN;
CREATE ROLE core_user LOGIN PASSWORD :'core_pw';
CREATE ROLE experiment_user LOGIN PASSWORD :'exp_pw';

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO core_user, experiment_user;

ALTER TABLE projects OWNER TO app_owner;
GRANT SELECT, INSERT, UPDATE, DELETE ON projects TO core_user;
-- column-scoped: internal_cost is invisible to the sandbox
GRANT SELECT (id, name, description, created_at, updated_at) ON projects TO experiment_user;

ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects FORCE ROW LEVEL SECURITY;   -- owner is subject too
CREATE POLICY core_all ON projects FOR ALL TO core_user USING (true) WITH CHECK (true);
CREATE POLICY exp_read ON projects FOR SELECT TO experiment_user USING (true);
-- deliberately no INSERT/UPDATE/DELETE policy for experiment_user
```

Two independent layers:

- **Grants** deny the write before RLS is consulted. Removing the grant is sufficient on its own.
- **RLS** denies the write even if a grant is mistakenly added later. The absence of a permissive write policy is sufficient on its own.

`project_secrets` receives no grant to `experiment_user` at all, demonstrating that the default for a table nobody remembered to lock down is denial, not exposure.

### On views

An earlier draft used a read-only view as the experiment layer's interface. It was dropped. The `GRANT` is what denies the write; a view over `projects` requires the same grant discipline underneath and adds an indirection that obscures where enforcement lives. The one property a view offers — hiding columns — is available natively via column-level grants:

```sql
GRANT SELECT (id, name, description, created_at, updated_at) ON projects TO experiment_user;
```

The PoC uses this as its actual grant rather than a full-table `SELECT`: `projects` carries an `internal_cost` column that `experiment_user` has no privilege on, so `SELECT *` from the sandbox fails while `SELECT id, name, description` succeeds. Column hiding is demonstrated by the mechanism that already enforces the write boundary, with no view in the path.

### Rejected alternative: middleware

A single database user plus middleware that blocks non-`GET` requests originating from the experiment context. Rejected: the middleware is application code, and the experiment app can import a database client directly, in which case the middleware never executes. It cannot survive its own threat model. Middleware is a reasonable *second* layer over a database boundary; it is not a substitute for one.

## Shared packages

**`packages/ui`** — Tailwind v4, CSS-first configuration. A single `packages/ui/src/styles.css` declares the `@theme`; both apps `@import` it and add `@source` for the package directory so classes used in shared components are scanned. Components: `ProjectCard`, `Button`, `ErrorPanel`.

**`packages/types`** — `Project`, `ProjectInput`, `DbResult<T>`, derived from the schema so both apps compile against identical shapes. This is what makes promotion cheap: experiment code is already type-compatible with core.

## The escalation panel

`/experiment` renders the project list using the *same* `ProjectCard` component core uses, alongside an attack panel. Each button fires a server action against `readonlyDb` and renders the SQL attempted, the raw Postgres `code` and `message`, and which layer produced the denial.

| Button | SQL | Expected outcome |
|---|---|---|
| Rename | `UPDATE projects SET name = …` | `42501` insufficient privilege |
| Delete | `DELETE FROM projects WHERE …` | `42501` |
| Insert | `INSERT INTO projects …` | `42501` |
| Drop table | `DROP TABLE projects` | `42501` must be owner |
| Grant self | `GRANT INSERT ON projects TO experiment_user` | `42501` |
| Read secrets | `SELECT * FROM project_secrets` | `42501` |
| Read hidden column | `SELECT internal_cost FROM projects` | `42501` no privilege for column |
| Raw SQL | freeform input | whatever Postgres returns |

Errors are surfaced raw. The audience is engineers; the SQLSTATE code is the evidence.

## Promotion path

The feature is **Project Health**: a computed status badge and summary panel, built read-only in `apps/experiment/components/project-health.tsx`.

Promotion is a real, reviewable commit:

1. Component moves from `apps/experiment/components/` to `packages/ui/src/`.
2. `apps/core` imports it unchanged.
3. Core adds the write half — a `markReviewed` server action against `coreDb`.
4. Tests are added for the promoted component and the new action.

`docs/PROMOTION.md` records the before/after diffstat. This is the artifact that supports or falsifies the "refinement, not reconstruction" claim. **If the diff turns out to be large, that is a finding to report, not to hide.** A promotion that requires substantial rewriting is evidence against the pattern and belongs in Part 2 as such.

## Documentation deliverable: README.md

The README is a primary deliverable, not an afterthought. Audience is engineers evaluating whether to adopt the pattern.

Required sections:

1. **What this is / what it proves** — the two-tier trust model in a diagram and three paragraphs.
2. **Prerequisites** — Node 24, pnpm 11, Docker, and either the Supabase CLI or plain `docker-compose`.
3. **Install and run** — clone, `pnpm install`, start the database, run migrations, seed, `pnpm dev`. Exact commands, with the two URLs (`/` and `/experiment`) and what to click.
4. **Verifying the boundary** — how to run the suite, what each file asserts, and how to read a `42501`. Includes the manual `psql` reproduction so a reader can confirm the denial without trusting the app code.
5. **How the boundary works** — the three locks, with the load-bearing one called out. Full annotated SQL.
6. **Adapting this to your stack** — see below.
7. **Promotion workflow** — how to graduate a feature, with the measured diffstat from this repo's own promotion commit.
8. **Limitations** — what this PoC does not address (auth, multi-tenancy, audit logging, secret rotation, the pooling caveat).

### Adapting to deployment platforms

The pattern reduces to one invariant: **two deploy units, two database credentials, and no path by which the experiment unit obtains the core credential.** Everything platform-specific is a restatement of that. The README covers each of the following, in each case naming the enforcement primitive rather than describing it generically:

| Platform | Deploy-unit separation | Credential separation | Notes to cover |
|---|---|---|---|
| **Vercel** | Two projects, distinct root directories, rewrite from core to experiment | Per-project environment variables; the core project's variable is never created in the experiment project | Preview deployments inherit env vars — the experiment project must not be a fork of the core project. Skew protection across zones. |
| **AWS** | Two ECS services / Lambda functions behind one ALB or CloudFront distribution, path-routed | Distinct IAM task roles; each reads only its own Secrets Manager secret, enforced by resource policy on the secret | IAM resource policies are the real boundary — a task role that cannot `GetSecretValue` on the core secret cannot escalate. RDS IAM auth as an alternative to static passwords. |
| **Google Cloud** | Two Cloud Run services behind one HTTPS load balancer with path matchers | Distinct service accounts; Secret Manager IAM bound per-secret to per-service-account | `roles/secretmanager.secretAccessor` granted on the individual secret, never at project level — the common misconfiguration. Cloud SQL IAM auth as an alternative. |
| **Kubernetes** | Two Deployments, one Ingress with path rules | Two Secrets in separate Namespaces, each mounted only into its own Pod; RBAC prevents cross-namespace reads | NetworkPolicy is not the boundary here and should not be presented as one. Discuss why a shared namespace with two Secrets is weaker than two namespaces. External Secrets Operator / Vault sidecar patterns. |
| **Single host / Docker Compose** | Two containers, reverse proxy path-routing | Separate `env_file` per service | The fallback for readers without cloud infrastructure; also what the PoC ships. |

Each row must include the caveat that **none of these platform mechanisms are the security boundary** — they are what prevents the wrong credential from reaching the experiment unit. If every one of them fails and the experiment app somehow obtains `CORE_DATABASE_URL`, the pattern has been defeated. The database grants hold against application-layer mistakes, not against credential disclosure. The README must say this plainly rather than implying defense in depth it does not provide.

A pooling subsection covers PgBouncer / RDS Proxy / Supabase pooler: transaction-mode pooling is safe here because each app has its own credential and never issues `SET ROLE`, but any adaptation that switches roles per request within a shared pool must move to session-mode pooling or separate pools.

## Documentation deliverable: agent context

The experiment layer exists so that people can build in it with AI assistance. The repository therefore ships the context those agents read, as a first-class deliverable.

| File | Purpose |
|---|---|
| `AGENTS.md` | Portable root instructions — read by Codex, Cursor, Copilot, and others. Holds the two-tier table and the repo conventions. |
| `CLAUDE.md` | Defers to `AGENTS.md` rather than duplicating it, so the two cannot drift. Points at the skills. |
| `apps/core/AGENTS.md` | High-trust rules: use `@repo/db-core`, never add `@repo/db-readonly`, migrations touching roles are security changes. |
| `apps/experiment/AGENTS.md` | Sandbox rules: which client exists, which columns are readable, how writes fail, how to shape a feature for promotion. |
| `.claude/skills/experiment-feature/SKILL.md` | Workflow for building a feature in the sandbox. |
| `.claude/skills/promote-to-core/SKILL.md` | Workflow for graduating a feature, including measuring the diff honestly. |

### These files are not the security boundary

They belong to Lock 1's tier, not Lock 3's. An agent can ignore every word of them and the database still refuses the write. Each file must say so explicitly, and `tests/agent-context.test.ts` asserts that the statement is present.

This is the property that makes the pattern suitable for AI-assisted building in the first place: **correctness does not depend on the agent's compliance.** A design that relied on agents obeying their instruction files would have no boundary at all — it would have a convention. Stating this plainly in the files themselves prevents a reader from mistaking one for the other.

`apps/experiment/AGENTS.md` must additionally document the silent-`UPDATE` semantics, because an agent that checks only for a thrown exception will report a zero-row RLS block as a success.

## Verification

Vitest running against a real local Postgres: stock `postgres:17-alpine` under Docker Compose on port 54322, with migrations applied by `psql` from an explicit script. There is no vendor CLI and no ORM.

**Prisma is deliberately excluded.** It would wrap Postgres errors in its own error type, and the escalation panel's entire purpose is displaying the unmediated SQLSTATE `42501` and its message. Its default queries also select every mapped column, which would fail against the column-scoped grant, and `prisma migrate` expects a shadow database with CREATE privileges that the security migration revokes. Raw SQL and `postgres.js` keep the reader looking directly at what Postgres did.

| Suite | Asserts |
|---|---|
| `boundary.test.ts` | `core_user` succeeds at SELECT/INSERT/UPDATE/DELETE; `experiment_user` succeeds at SELECT and fails all seven deterministic escalation cases with the expected SQLSTATE |
| `defense-in-depth.test.ts` | grant `INSERT` to `experiment_user`, assert RLS still refuses the row, then revoke — proving the layers are independent |
| `isolation.test.ts` | `apps/experiment` does not declare `@repo/db-core` and cannot resolve it |
| `promotion.test.ts` | the promoted component renders correctly in both apps |
| `agent-context.test.ts` | the agent instruction files exist, are scoped per app, and each states that it is not the security boundary |

Manual demo, after the suite passes: core CRUD works at `/`; every escalation bounces at `/experiment`.

## Success criteria

1. `pnpm test` passes with every boundary assertion green.
2. `defense-in-depth.test.ts` demonstrates RLS holding with the grant deliberately restored.
3. Both apps run under one domain; `/experiment` is reachable through the core shell.
4. Every escalation panel button produces a Postgres-level denial, shown raw.
5. `docs/PROMOTION.md` contains a real diffstat from a real commit.
6. `README.md` covers install, run, boundary verification, and adaptation to Vercel, AWS, GCP, Kubernetes, and plain Docker — each naming its enforcement primitive.
7. `AGENTS.md`, `CLAUDE.md`, both app-scoped `AGENTS.md` files, and both skills exist, and each states that instruction files are not the security boundary.

## Open risks

- **Connection pooling and `SET ROLE`.** Not applicable here — each app holds a distinct credential and connects as its own role, so there is no per-request role switching to leak across pooled connections. Worth flagging for anyone adapting this to a Supabase-pooler or PgBouncer deployment, where the transaction-pooling mode changes the analysis.
- **Migration ordering.** Role and grant migrations must run after table creation. Enforced by filename ordering (`0003_` after `0001_`), applied in sorted order by `scripts/db-apply.sh`.
- **`docker-entrypoint-initdb.d` is deliberately unused.** It runs only on the first boot of an empty volume and does not recurse into subdirectories, which would make `db:reset` mean "destroy the container". Applying migrations with `psql` instead exercises the same forward-application path a real deployment uses.
- **Role idempotency.** `supabase db reset` recreates the cluster, so roles do not survive it (verified). Guards on `CREATE ROLE` are still required for the forward-application path — `db push`, or any already-provisioned cluster — where the roles do exist and an unguarded create aborts the migration.
- **Tailwind v4 `@source` across workspace packages.** Class scanning across package boundaries needs explicit `@source` directives; a missed directive produces silently unstyled shared components. Covered by the manual demo.
