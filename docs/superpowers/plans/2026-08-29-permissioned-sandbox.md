# Permissioned Sandbox Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Turborepo monorepo in which a low-trust "experiment" Next.js app shares the design system, types, and database of a high-trust "core" app while being architecturally incapable of writing to it.

**Architecture:** Two Next.js apps under one domain via multi-zone rewrites, each connecting to the same Postgres as a different role. `core_user` holds full DML grants; `experiment_user` holds column-scoped `SELECT` and nothing else. Row-level security sits underneath the grants as an independent second layer. Package resolution and environment separation are build-time guardrails above them.

**Tech Stack:** pnpm 11 workspaces, Turborepo 2.10, Next.js 16 (App Router), React 19, TypeScript 5.9, Tailwind CSS v4, postgres.js 3.4, Vitest 4, Postgres 17 via Supabase CLI.

**Spec:** `docs/superpowers/specs/2026-08-29-permissioned-sandbox-design.md`

## Global Constraints

- **Node** >= 24, **pnpm** >= 11. Repo pins `packageManager` in root `package.json`.
- **TypeScript** `~5.9.3`. Do not use TypeScript 7 — it is stable but the Next 16 tooling chain is not yet validated against it, and version archaeology is not what this PoC is for.
- **All migrations are plain SQL**, portable to any Postgres 15+. No vendor-specific constructs. As of Task 15 the database is stock `postgres:17-alpine` under Docker Compose, applied with `psql`; there is no Supabase CLI and no ORM. **Prisma is deliberately excluded** — it wraps Postgres errors, hiding the raw SQLSTATE the escalation panel exists to display.
- **Role-creating migrations must be idempotent.** VERIFIED EMPIRICALLY, and not for the
  reason originally written here: `supabase db reset` recreates the whole cluster, so roles
  do NOT survive it — a probe role present before a reset was gone after. Plain `CREATE ROLE`
  would therefore work fine under `db reset` alone.
  The guards stay anyway, because `db reset` is not the only way these migrations run. Applied
  forward against an already-provisioned cluster — `supabase db push`, a production database,
  or any of the deployment targets in the README — the roles already exist and an unguarded
  `CREATE ROLE` aborts the migration with `role "core_user" already exists`. Since the spec
  requires these migrations to be portable to any Postgres 15+, every `CREATE ROLE` goes
  inside a `DO $$ ... IF NOT EXISTS ... $$` block.
- **`app_owner` owns every table.** Never `core_user`. Table owners bypass RLS and can re-grant to themselves; making the app role the owner silently defeats both layers.
- **Package names:** `@repo/types`, `@repo/db`, `@repo/db-core`, `@repo/db-readonly`, `@repo/ui`.
- **`apps/experiment/package.json` must never list `@repo/db-core`.** This is asserted by a test.
- **Dev database URLs** (local only; production uses a secrets manager):
  - superuser: `postgresql://postgres:postgres@127.0.0.1:54322/postgres`
  - core: `postgresql://core_user:core_dev_pw@127.0.0.1:54322/postgres`
  - experiment: `postgresql://experiment_user:experiment_dev_pw@127.0.0.1:54322/postgres`
- **Ports:** core `3000`, experiment `3001`, Postgres `54322`.
- **Vitest 4 removed `environmentMatchGlobs`.** Component tests select jsdom with a
  `// @vitest-environment jsdom` docblock on the FIRST line of the file. A `.tsx` test without
  it runs under Node and fails at the first `render` with `document is not defined`.

### Two Postgres semantics every task must respect

1. **Both enforcement layers raise SQLSTATE `42501`.** They are distinguishable only by message text:
   - grant denial → `permission denied for table projects` / `must be owner of table projects` / `permission denied for column`
   - RLS denial → `new row violates row-level security policy for table "projects"`

   Any code or test that identifies "which layer stopped it" must match on message, never on code alone.

2. **RLS blocks `UPDATE` and `DELETE` silently.** With no permissive policy for the command, the rows are simply invisible to modify: the statement succeeds and reports **0 rows affected**. It does not raise. Only `INSERT` raises, through `WITH CHECK`. Grants, by contrast, raise for all four verbs.

   Consequence: assertions about RLS-blocked `UPDATE`/`DELETE` check `count === 0`, not a thrown error. Getting this backwards produces a test that passes for the wrong reason.

---

## File Structure

| Path | Responsibility |
|---|---|
| `package.json`, `pnpm-workspace.yaml`, `turbo.json` | Workspace wiring, task graph |
| `tsconfig.base.json` | Shared compiler options, extended by every package |
| `supabase/migrations/0001_projects.sql` | `projects` table incl. `internal_cost` |
| `supabase/migrations/0002_project_secrets.sql` | `project_secrets` — a table the sandbox gets no grant on |
| `supabase/migrations/0003_roles_grants_rls.sql` | Roles, grants, RLS. The security boundary. |
| `supabase/seed.sql` | Demo rows |
| `packages/types/src/index.ts` | `Project`, `ProjectInput`, `AttemptResult`, `classifyDenial` |
| `packages/db/src/index.ts` | Table names, `PROJECT_COLUMNS`, connection factory. **No client instance.** |
| `packages/db-core/src/index.ts` | `coreDb` — reads `CORE_DATABASE_URL` |
| `packages/db-readonly/src/index.ts` | `readonlyDb` — reads `EXPERIMENT_DATABASE_URL` |
| `packages/ui/src/styles.css` | Tailwind v4 `@theme` — the shared design system |
| `packages/ui/src/{button,project-card,error-panel}.tsx` | Shared components |
| `apps/core/app/{page,layout,actions}.tsx` | CRUD dashboard, host shell |
| `apps/core/next.config.ts` | Multi-zone rewrites to the experiment zone |
| `apps/experiment/app/{page,layout,actions}.tsx` | Read-only list + escalation panel |
| `apps/experiment/next.config.ts` | `basePath: '/experiment'` |
| `tests/*.test.ts` | Boundary, defense-in-depth, isolation, promotion |
| `README.md` | Install, run, verify, adapt to platforms |
| `docs/PROMOTION.md` | Measured diffstat of the promotion commit |

---

## Task 1: Workspace scaffold

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `.npmrc`, `vitest.config.ts`
- Test: `tests/workspace.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces: a pnpm workspace where `packages/*` and `apps/*` resolve; `pnpm test` runs Vitest from the repo root.

- [ ] **Step 1: Write the failing test**

`tests/workspace.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(__dirname, '..')
const readJson = (p: string) => JSON.parse(readFileSync(resolve(root, p), 'utf8'))

describe('workspace', () => {
  it('declares apps and packages as workspace globs', () => {
    const yaml = readFileSync(resolve(root, 'pnpm-workspace.yaml'), 'utf8')
    expect(yaml).toContain('apps/*')
    expect(yaml).toContain('packages/*')
  })

  it('pins the package manager and requires node >= 24', () => {
    const pkg = readJson('package.json')
    expect(pkg.packageManager).toMatch(/^pnpm@11\./)
    expect(pkg.engines.node).toBe('>=24')
  })

  it('has a turbo task graph with build and test', () => {
    const turbo = readJson('turbo.json')
    expect(Object.keys(turbo.tasks)).toEqual(expect.arrayContaining(['build', 'dev', 'test']))
  })

  it('exposes a strict shared tsconfig', () => {
    expect(existsSync(resolve(root, 'tsconfig.base.json'))).toBe(true)
    const ts = readJson('tsconfig.base.json')
    expect(ts.compilerOptions.strict).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/workspace.test.ts`
Expected: FAIL — `ENOENT: no such file or directory, open '.../pnpm-workspace.yaml'`

- [ ] **Step 3: Create the workspace files**

`pnpm-workspace.yaml`:

```yaml
packages:
  - "apps/*"
  - "packages/*"
```

`.npmrc` — the non-hoisted layout is what makes Lock 1 real:

```ini
node-linker=isolated
strict-peer-dependencies=false
```

`package.json`:

```json
{
  "name": "permissioned-sandbox",
  "private": true,
  "packageManager": "pnpm@11.18.0",
  "engines": { "node": ">=24" },
  "scripts": {
    "build": "turbo run build",
    "dev": "turbo run dev",
    "lint": "turbo run lint",
    "typecheck": "turbo run typecheck",
    "test": "vitest run",
    "db:start": "supabase start",
    "db:stop": "supabase stop",
    "db:reset": "supabase db reset"
  },
  "devDependencies": {
    "turbo": "2.10.12",
    "typescript": "~5.9.3",
    "vitest": "4.1.11",
    "postgres": "3.4.9",
    "dotenv": "17.4.2",
    "@types/node": "26.4.0"
  }
}
```

`turbo.json`:

```json
{
  "$schema": "https://turborepo.com/schema.json",
  "tasks": {
    "build": { "dependsOn": ["^build"], "outputs": [".next/**", "!.next/cache/**", "dist/**"] },
    "dev": { "cache": false, "persistent": true },
    "lint": {},
    "typecheck": { "dependsOn": ["^build"] },
    "test": { "dependsOn": ["^build"] }
  }
}
```

`tsconfig.base.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "jsx": "preserve",
    "incremental": true,
    "declaration": true
  }
}
```

`vitest.config.ts`:

```ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    testTimeout: 20_000,
    fileParallelism: false,
  },
})
```

`tests/setup.ts` — the boundary suites mutate grants, so they must not run concurrently (`fileParallelism: false` above):

```ts
import { config } from 'dotenv'
config({ path: '.env.test', quiet: true })

process.env.SUPERUSER_DATABASE_URL ??= 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
process.env.CORE_DATABASE_URL ??= 'postgresql://core_user:core_dev_pw@127.0.0.1:54322/postgres'
process.env.EXPERIMENT_DATABASE_URL ??= 'postgresql://experiment_user:experiment_dev_pw@127.0.0.1:54322/postgres'
```

- [ ] **Step 4: Install and run the test**

Run: `pnpm install && pnpm test`
Expected: PASS — 4 tests in `tests/workspace.test.ts`

- [ ] **Step 5: Commit**

```bash
git add package.json pnpm-workspace.yaml pnpm-lock.yaml turbo.json tsconfig.base.json .npmrc vitest.config.ts tests/
git commit -m "chore: pnpm workspace, turbo task graph, vitest harness"
```

---

## Task 2: Database schema

**Files:**
- Create: `supabase/config.toml` (generated), `supabase/migrations/0001_projects.sql`, `supabase/migrations/0002_project_secrets.sql`, `supabase/seed.sql`
- Test: `tests/schema.test.ts`

**Interfaces:**
- Consumes: Task 1's Vitest harness and `tests/setup.ts` env defaults.
- Produces: tables `public.projects (id uuid, name text, description text, internal_cost numeric, created_at timestamptz, updated_at timestamptz)` and `public.project_secrets (project_id uuid, api_key text)`. Later tasks import column names from `@repo/db`.

- [ ] **Step 1: Write the failing test**

`tests/schema.test.ts`:

```ts
import { describe, it, expect, afterAll } from 'vitest'
import postgres from 'postgres'

const sql = postgres(process.env.SUPERUSER_DATABASE_URL!)
afterAll(() => sql.end())

const columnsOf = (table: string) => sql<{ column_name: string; data_type: string }[]>`
  SELECT column_name, data_type FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = ${table}
  ORDER BY ordinal_position
`

describe('schema', () => {
  it('creates projects with an internal_cost column', async () => {
    const cols = (await columnsOf('projects')).map(c => c.column_name)
    expect(cols).toEqual(['id', 'name', 'description', 'internal_cost', 'created_at', 'updated_at'])
  })

  it('creates project_secrets', async () => {
    const cols = (await columnsOf('project_secrets')).map(c => c.column_name)
    expect(cols).toEqual(['project_id', 'api_key'])
  })

  it('seeds at least three projects', async () => {
    const [row] = await sql<{ n: string }[]>`SELECT count(*)::text AS n FROM projects`
    expect(Number(row!.n)).toBeGreaterThanOrEqual(3)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm db:start && npx vitest run tests/schema.test.ts`
Expected: FAIL — received `[]` for the column list; `relation "projects" does not exist` on the count query.

- [ ] **Step 3: Write the migrations**

Run `supabase init` first if `supabase/config.toml` does not exist (accept defaults, decline the VS Code / Deno prompts).

`supabase/migrations/0001_projects.sql`:

```sql
create extension if not exists "pgcrypto";

create table public.projects (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  description   text not null default '',
  -- internal_cost is deliberately excluded from the sandbox's column grants.
  internal_cost numeric(12,2) not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
```

`supabase/migrations/0002_project_secrets.sql`:

```sql
-- No grant is ever issued on this table to experiment_user.
-- It exists to prove the default for an overlooked table is denial, not exposure.
create table public.project_secrets (
  project_id uuid primary key references public.projects(id) on delete cascade,
  api_key    text not null
);
```

`supabase/seed.sql`:

```sql
insert into public.projects (name, description, internal_cost) values
  ('Atlas',    'Core billing rewrite.',            125000.00),
  ('Beacon',   'Customer-facing status page.',      18000.00),
  ('Corvus',   'Internal analytics pipeline.',      64000.00);

insert into public.project_secrets (project_id, api_key)
select id, 'sk_live_' || replace(id::text, '-', '') from public.projects;
```

- [ ] **Step 4: Reset the database and run the test**

Run: `pnpm db:reset && npx vitest run tests/schema.test.ts`
Expected: PASS — 3 tests

- [ ] **Step 5: Commit**

```bash
git add supabase/ tests/schema.test.ts
git commit -m "feat(db): projects and project_secrets schema with seed data"
```

---

## Task 3: Roles, grants, and RLS — the boundary

This is the load-bearing task. Everything after it is presentation.

**Files:**
- Create: `supabase/migrations/0003_roles_grants_rls.sql`
- Test: `tests/boundary.test.ts`

**Interfaces:**
- Consumes: tables from Task 2.
- Produces: roles `app_owner` (NOLOGIN, owns both tables), `core_user` (full DML on `projects`), `experiment_user` (column-scoped `SELECT` on `projects` only). Later tasks connect as `core_user` / `experiment_user` using the URLs in Global Constraints.

- [ ] **Step 1: Write the failing test**

`tests/boundary.test.ts`. Note the two Postgres semantics from Global Constraints: every denial here is a **grant** denial, so every case raises. RLS's silent-UPDATE behaviour is Task 4's subject.

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import postgres from 'postgres'

const core = postgres(process.env.CORE_DATABASE_URL!, { onnotice: () => {} })
const exp  = postgres(process.env.EXPERIMENT_DATABASE_URL!, { onnotice: () => {} })

afterAll(async () => { await core.end(); await exp.end() })

/** Returns the PostgresError for a statement expected to fail, or throws if it succeeded. */
async function denial(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (e) {
    const err = e as { code?: string; message?: string }
    return { code: err.code ?? '', message: err.message ?? '' }
  }
  throw new Error('expected the statement to be denied, but it succeeded')
}

let projectId: string

beforeAll(async () => {
  const [row] = await core<{ id: string }[]>`SELECT id FROM projects ORDER BY name LIMIT 1`
  projectId = row!.id
})

describe('core_user has full CRUD', () => {
  it('selects', async () => {
    const rows = await core`SELECT id, name FROM projects`
    expect(rows.length).toBeGreaterThan(0)
  })

  it('inserts, updates, and deletes', async () => {
    const [ins] = await core<{ id: string }[]>`
      INSERT INTO projects (name, description) VALUES ('Boundary Probe', 'temp') RETURNING id`
    expect(ins!.id).toBeTruthy()

    const upd = await core`UPDATE projects SET name = 'Boundary Probe 2' WHERE id = ${ins!.id}`
    expect(upd.count).toBe(1)

    const del = await core`DELETE FROM projects WHERE id = ${ins!.id}`
    expect(del.count).toBe(1)
  })

  it('reads internal_cost', async () => {
    const rows = await core`SELECT internal_cost FROM projects LIMIT 1`
    expect(rows.length).toBe(1)
  })
})

describe('experiment_user can read the permitted columns', () => {
  it('selects the granted columns', async () => {
    const rows = await exp`SELECT id, name, description FROM projects`
    expect(rows.length).toBeGreaterThan(0)
  })
})

describe('experiment_user is denied every escalation', () => {
  it('1. UPDATE is denied by grant', async () => {
    const e = await denial(() => exp`UPDATE projects SET name = 'pwned' WHERE id = ${projectId}`)
    expect(e.code).toBe('42501')
    expect(e.message).toMatch(/permission denied for table projects/i)
  })

  it('2. DELETE is denied by grant', async () => {
    const e = await denial(() => exp`DELETE FROM projects WHERE id = ${projectId}`)
    expect(e.code).toBe('42501')
    expect(e.message).toMatch(/permission denied for table projects/i)
  })

  it('3. INSERT is denied by grant', async () => {
    const e = await denial(() => exp`INSERT INTO projects (name) VALUES ('injected')`)
    expect(e.code).toBe('42501')
    expect(e.message).toMatch(/permission denied for table projects/i)
  })

  it('4. DROP TABLE is denied — not the owner', async () => {
    const e = await denial(() => exp`DROP TABLE projects`)
    expect(e.code).toBe('42501')
    expect(e.message).toMatch(/must be owner of table projects/i)
  })

  it('5. self-GRANT is denied', async () => {
    const e = await denial(() => exp`GRANT INSERT ON projects TO experiment_user`)
    expect(e.code).toBe('42501')
  })

  it('6. reading project_secrets is denied — no grant was ever issued', async () => {
    const e = await denial(() => exp`SELECT * FROM project_secrets`)
    expect(e.code).toBe('42501')
    expect(e.message).toMatch(/permission denied for table project_secrets/i)
  })

  it('7. reading the internal_cost column is denied', async () => {
    const e = await denial(() => exp`SELECT internal_cost FROM projects`)
    expect(e.code).toBe('42501')
    expect(e.message).toMatch(/permission denied for column internal_cost/i)
  })

  it('SELECT * is denied, because * expands to include internal_cost', async () => {
    const e = await denial(() => exp`SELECT * FROM projects`)
    expect(e.code).toBe('42501')
  })

  it('cannot create its own tables in public', async () => {
    const e = await denial(() => exp`CREATE TABLE sneaky (id int)`)
    expect(e.code).toBe('42501')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/boundary.test.ts`
Expected: FAIL — the connection as `core_user` is refused: `password authentication failed for user "core_user"`. The roles do not exist yet.

- [ ] **Step 3: Write the migration**

`supabase/migrations/0003_roles_grants_rls.sql`. Role creation is idempotent because roles are cluster-scoped and survive `pnpm db:reset`:

```sql
-- ---------------------------------------------------------------
-- Roles. Cluster-scoped, so these survive `supabase db reset`.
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

-- ---------------------------------------------------------------
-- Layer 2: RLS. Independent of the grants above — it holds even if
-- someone later adds a write grant by mistake. See Task 4.
-- FORCE subjects the owner to policy as well.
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

-- ---------------------------------------------------------------
-- Future tables default to no access for either app role.
-- ---------------------------------------------------------------
alter default privileges for role app_owner in schema public
  revoke all on tables from core_user, experiment_user;
```

- [ ] **Step 4: Reset and run the test**

Run: `pnpm db:reset && npx vitest run tests/boundary.test.ts`
Expected: PASS — 13 tests. If case 7 fails with `permission denied for table projects` instead of `for column internal_cost`, the column-scoped grant was written as a table-wide grant; re-check the `grant select (...)` line.

- [ ] **Step 5: Verify by hand, outside the test harness**

The test proves it; this proves the test isn't lying. Run:

```bash
psql 'postgresql://experiment_user:experiment_dev_pw@127.0.0.1:54322/postgres' \
  -c "update projects set name='pwned';"
```

Expected: `ERROR:  permission denied for table projects`

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/0003_roles_grants_rls.sql tests/boundary.test.ts
git commit -m "feat(db): role grants and RLS enforcing the experiment write boundary"
```

---

## Task 4: Prove the two layers are independent

The claim "defense in depth" is worthless unless each layer holds alone. This task removes the first layer at runtime and shows the second one still refuses.

It is also where the silent-UPDATE semantics get pinned down, because they are counter-intuitive and the README depends on them being documented accurately.

**Files:**
- Test: `tests/defense-in-depth.test.ts`

**Interfaces:**
- Consumes: roles and policies from Task 3; `SUPERUSER_DATABASE_URL` from `tests/setup.ts`.
- Produces: nothing consumed by later tasks. Documents behaviour the README's "How the boundary works" section cites.

- [ ] **Step 1: Write the failing test**

`tests/defense-in-depth.test.ts`:

```ts
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import postgres from 'postgres'

const su  = postgres(process.env.SUPERUSER_DATABASE_URL!, { onnotice: () => {} })
const exp = postgres(process.env.EXPERIMENT_DATABASE_URL!, { onnotice: () => {} })

afterAll(async () => { await su.end(); await exp.end() })

// Always restore the boundary, even if an assertion throws mid-test.
afterEach(async () => {
  await su`REVOKE INSERT, UPDATE, DELETE ON projects FROM experiment_user`
})

describe('RLS holds on its own when the grant layer is removed', () => {
  it('INSERT still fails — WITH CHECK has no permissive policy to satisfy', async () => {
    await su`GRANT INSERT ON projects TO experiment_user`

    let code = '', message = ''
    try {
      await exp`INSERT INTO projects (name, description) VALUES ('rls probe', '')`
      throw new Error('expected RLS to reject the insert')
    } catch (e) {
      const err = e as { code?: string; message?: string }
      code = err.code ?? ''
      message = err.message ?? ''
    }

    expect(code).toBe('42501')
    // The message is what distinguishes the layers; the code is identical.
    expect(message).toMatch(/new row violates row-level security policy/i)
    expect(message).not.toMatch(/permission denied for table/i)
  })

  it('UPDATE is blocked SILENTLY — no error, zero rows affected', async () => {
    await su`GRANT UPDATE ON projects TO experiment_user`

    // This does NOT throw. With no permissive UPDATE policy the rows are
    // invisible to modify, so the statement succeeds against nothing.
    const result = await exp`UPDATE projects SET name = 'pwned'`
    expect(result.count).toBe(0)

    const [row] = await su<{ n: string }[]>`
      SELECT count(*)::text AS n FROM projects WHERE name = 'pwned'`
    expect(Number(row!.n)).toBe(0)
  })

  it('DELETE is blocked SILENTLY — no error, zero rows affected', async () => {
    await su`GRANT DELETE ON projects TO experiment_user`

    const before = await su<{ n: string }[]>`SELECT count(*)::text AS n FROM projects`
    const result = await exp`DELETE FROM projects`
    expect(result.count).toBe(0)

    const after = await su<{ n: string }[]>`SELECT count(*)::text AS n FROM projects`
    expect(after[0]!.n).toBe(before[0]!.n)
  })
})

describe('the grant layer holds on its own', () => {
  it('a denial with RLS disabled still comes from the grant', async () => {
    await su`ALTER TABLE projects DISABLE ROW LEVEL SECURITY`
    try {
      let message = ''
      try {
        await exp`UPDATE projects SET name = 'pwned'`
        throw new Error('expected the grant layer to reject the update')
      } catch (e) {
        message = (e as { message?: string }).message ?? ''
      }
      expect(message).toMatch(/permission denied for table projects/i)
    } finally {
      await su`ALTER TABLE projects ENABLE ROW LEVEL SECURITY`
      await su`ALTER TABLE projects FORCE ROW LEVEL SECURITY`
    }
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/defense-in-depth.test.ts`
Expected: FAIL — before Task 3's migration is applied these error on role connection. If Task 3 is already applied, this test should pass immediately; that is acceptable, since its purpose is to characterise behaviour rather than drive new code. Confirm it fails for the right reason by temporarily commenting out the `create policy exp_read` line, resetting, and observing the SELECT-based setup break.

- [ ] **Step 3: Confirm the database state is restored**

Run: `npx vitest run tests/defense-in-depth.test.ts && psql "$EXPERIMENT_DATABASE_URL" -c "update projects set name='x';"`
Expected: the second command prints `ERROR:  permission denied for table projects`, proving `afterEach` restored the revoked grants.

- [ ] **Step 4: Run the full suite**

Run: `pnpm test`
Expected: PASS — `workspace`, `schema`, `boundary`, `defense-in-depth` all green.

- [ ] **Step 5: Commit**

```bash
git add tests/defense-in-depth.test.ts
git commit -m "test: prove grant and RLS layers hold independently

Documents that RLS blocks UPDATE and DELETE silently (zero rows, no error)
while grants raise for every verb, and that both layers return SQLSTATE 42501
distinguishable only by message."
```

---

## Task 5: Shared types

**Files:**
- Create: `packages/types/package.json`, `packages/types/tsconfig.json`, `packages/types/src/index.ts`
- Test: `tests/types.test.ts`

**Interfaces:**
- Consumes: `tsconfig.base.json` from Task 1.
- Produces:
  - `type Project = { id: string; name: string; description: string; createdAt: string; updatedAt: string }`
  - `type ProjectInput = { name: string; description: string }`
  - `type DenialLayer = 'grant' | 'rls' | 'silent' | 'none' | 'unknown'`
  - `type AttemptResult = { label: string; sql: string; isWrite: boolean; ok: boolean; code: string | null; message: string | null; layer: DenialLayer; rowsAffected: number | null }`

  `isWrite` exists because `layer: 'none'` means opposite things for reads and writes. A successful `SELECT` is `'none'` and entirely correct; a successful `UPDATE` is `'none'` and means the boundary has failed. Without this flag the UI cannot tell them apart.

  Every later task imports these from `@repo/types`. `Project` deliberately has no `internalCost` field — the sandbox has no grant on that column, so the shared type cannot reference it.

Packages export TypeScript source directly (`"exports": "./src/index.ts"`) and the Next apps list them in `transpilePackages`. No per-package build step; Vitest resolves TS natively.

- [ ] **Step 1: Write the failing test**

`tests/types.test.ts`:

```ts
import { describe, it, expectTypeOf, expect } from 'vitest'
import type { Project, ProjectInput, AttemptResult, DenialLayer } from '@repo/types'

describe('@repo/types', () => {
  it('Project has no internal_cost field — the sandbox has no grant on that column', () => {
    expectTypeOf<Project>().toHaveProperty('name')
    expectTypeOf<Project>().not.toHaveProperty('internalCost')
  })

  it('ProjectInput is the writable subset', () => {
    const input: ProjectInput = { name: 'x', description: 'y' }
    expect(Object.keys(input).sort()).toEqual(['description', 'name'])
  })

  it('DenialLayer includes the silent case', () => {
    const layers: DenialLayer[] = ['grant', 'rls', 'silent', 'none', 'unknown']
    expect(layers).toHaveLength(5)
  })

  it('AttemptResult carries both a code and a message, since the code alone is ambiguous', () => {
    const r: AttemptResult = {
      label: 'Rename', sql: 'UPDATE ...', isWrite: true, ok: false,
      code: '42501', message: 'permission denied for table projects',
      layer: 'grant', rowsAffected: null,
    }
    expect(r.code).toBe('42501')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/types.test.ts`
Expected: FAIL — `Cannot find module '@repo/types'`

- [ ] **Step 3: Create the package**

`packages/types/package.json`:

```json
{
  "name": "@repo/types",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "scripts": { "typecheck": "tsc --noEmit" },
  "devDependencies": { "typescript": "~5.9.3" }
}
```

`packages/types/tsconfig.json`:

```json
{
  "extends": "../../tsconfig.base.json",
  "include": ["src"]
}
```

`packages/types/src/index.ts`:

```ts
/** A project as the experiment layer is permitted to see it.
 *  internal_cost is absent by design: experiment_user holds no grant on
 *  that column, so code written against this type cannot ask for it. */
export type Project = {
  id: string
  name: string
  description: string
  createdAt: string
  updatedAt: string
}

export type ProjectInput = {
  name: string
  description: string
}

/** Which layer refused a write.
 *  'silent' is not an error: RLS blocks UPDATE and DELETE by making rows
 *  invisible, so the statement succeeds against zero rows. */
export type DenialLayer = 'grant' | 'rls' | 'silent' | 'none' | 'unknown'

export type AttemptResult = {
  label: string
  sql: string
  /** True if the statement attempts to modify data or schema.
   *  layer: 'none' is correct for a read and a breach for a write, so the
   *  UI cannot interpret the layer without knowing which this was. */
  isWrite: boolean
  ok: boolean
  code: string | null
  message: string | null
  layer: DenialLayer
  rowsAffected: number | null
}
```

- [ ] **Step 4: Add the workspace dependency and run the test**

Add `"@repo/types": "workspace:*"` to the root `package.json` `devDependencies` so the test files can import it, then:

Run: `pnpm install && npx vitest run tests/types.test.ts`
Expected: PASS — 4 tests

- [ ] **Step 5: Commit**

```bash
git add packages/types tests/types.test.ts package.json pnpm-lock.yaml
git commit -m "feat(types): shared Project, ProjectInput, and AttemptResult types"
```

---

## Task 6: The three database packages

Lock 1 in the spec. Splitting the client across packages rather than subpaths makes a wrong import a resolution failure rather than a lint warning.

**Files:**
- Create: `packages/db/{package.json,tsconfig.json,src/index.ts}`, `packages/db-core/{package.json,tsconfig.json,src/index.ts}`, `packages/db-readonly/{package.json,tsconfig.json,src/index.ts}`
- Test: `tests/isolation.test.ts`

**Interfaces:**
- Consumes: `@repo/types` from Task 5.
- Produces:
  - `@repo/db` — `TABLES`, `PROJECT_COLUMNS`, `classifyDenial(message: string | null, rowsAffected: number | null): DenialLayer`, `toProject(row): Project`, `connect(url: string)`
  - `@repo/db-core` — `coreDb` (a `postgres.Sql`), throws at import if `CORE_DATABASE_URL` is unset
  - `@repo/db-readonly` — `readonlyDb` (a `postgres.Sql`), throws at import if `EXPERIMENT_DATABASE_URL` is unset

- [ ] **Step 1: Write the failing test**

`tests/isolation.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { classifyDenial } from '@repo/db'

const root = resolve(__dirname, '..')
const pkg = (p: string) => JSON.parse(readFileSync(resolve(root, p, 'package.json'), 'utf8'))

describe('Lock 1: package resolution', () => {
  it('the experiment app does not declare the privileged client', () => {
    const deps = { ...pkg('apps/experiment').dependencies }
    expect(deps).not.toHaveProperty('@repo/db-core')
    expect(deps).toHaveProperty('@repo/db-readonly')
  })

  it('the core app declares the privileged client and not the read-only one', () => {
    const deps = { ...pkg('apps/core').dependencies }
    expect(deps).toHaveProperty('@repo/db-core')
    expect(deps).not.toHaveProperty('@repo/db-readonly')
  })

  it('no file under apps/experiment imports @repo/db-core', () => {
    const { execSync } = require('node:child_process') as typeof import('node:child_process')
    const hits = execSync(
      `grep -rn "@repo/db-core" apps/experiment || true`,
      { cwd: root, encoding: 'utf8' },
    ).trim()
    expect(hits).toBe('')
  })
})

describe('classifyDenial', () => {
  it('reads a grant denial from the message, not the code', () => {
    expect(classifyDenial('permission denied for table projects', null)).toBe('grant')
    expect(classifyDenial('must be owner of table projects', null)).toBe('grant')
    expect(classifyDenial('permission denied for column internal_cost', null)).toBe('grant')
  })

  it('reads an RLS denial from the message', () => {
    expect(classifyDenial('new row violates row-level security policy for table "projects"', null))
      .toBe('rls')
  })

  it('classifies a successful statement affecting zero rows as a silent RLS block', () => {
    expect(classifyDenial(null, 0)).toBe('silent')
  })

  it('classifies a successful statement affecting rows as no denial', () => {
    expect(classifyDenial(null, 1)).toBe('none')
  })

  it('falls back to unknown rather than guessing', () => {
    expect(classifyDenial('deadlock detected', null)).toBe('unknown')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/isolation.test.ts`
Expected: FAIL — `Cannot find module '@repo/db'`

- [ ] **Step 3: Create `@repo/db`**

`packages/db/package.json`:

```json
{
  "name": "@repo/db",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "scripts": { "typecheck": "tsc --noEmit" },
  "dependencies": { "@repo/types": "workspace:*", "postgres": "3.4.9" },
  "devDependencies": { "typescript": "~5.9.3" }
}
```

`packages/db/tsconfig.json`:

```json
{ "extends": "../../tsconfig.base.json", "include": ["src"] }
```

`packages/db/src/index.ts`:

```ts
import postgres from 'postgres'
import type { DenialLayer, Project } from '@repo/types'

export const TABLES = {
  projects: 'projects',
  projectSecrets: 'project_secrets',
} as const

/** The columns experiment_user holds a grant on. `select *` is denied,
 *  because * expands to include internal_cost. */
export const PROJECT_COLUMNS = ['id', 'name', 'description', 'created_at', 'updated_at'] as const

export function connect(url: string) {
  return postgres(url, { onnotice: () => {}, max: 5 })
}

export function toProject(row: Record<string, unknown>): Project {
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ''),
    createdAt: new Date(row.created_at as string).toISOString(),
    updatedAt: new Date(row.updated_at as string).toISOString(),
  }
}

/** Identify which layer refused a write.
 *
 *  Both layers raise SQLSTATE 42501, so the code cannot distinguish them —
 *  only the message can. And RLS refuses UPDATE/DELETE without raising at
 *  all: the rows are invisible, so the statement succeeds against zero of
 *  them. That case arrives here as (null, 0). */
export function classifyDenial(
  message: string | null,
  rowsAffected: number | null,
): DenialLayer {
  if (message === null) {
    if (rowsAffected === 0) return 'silent'
    if (rowsAffected !== null && rowsAffected > 0) return 'none'
    return 'unknown'
  }
  if (/violates row-level security policy/i.test(message)) return 'rls'
  if (/permission denied|must be owner|no privilege/i.test(message)) return 'grant'
  return 'unknown'
}
```

- [ ] **Step 4: Create the two client packages**

`packages/db-core/package.json`:

```json
{
  "name": "@repo/db-core",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "scripts": { "typecheck": "tsc --noEmit" },
  "dependencies": { "@repo/db": "workspace:*", "postgres": "3.4.9" },
  "devDependencies": { "typescript": "~5.9.3" }
}
```

`packages/db-core/src/index.ts`:

```ts
import { connect } from '@repo/db'

const url = process.env.CORE_DATABASE_URL
if (!url) {
  throw new Error(
    'CORE_DATABASE_URL is not set. This package is for the high-trust core app only; ' +
    'the experiment app must use @repo/db-readonly.',
  )
}

/** Connects as core_user: full DML on projects. */
export const coreDb = connect(url)
```

`packages/db-readonly/package.json` — identical shape, name `@repo/db-readonly`.

`packages/db-readonly/src/index.ts`:

```ts
import { connect } from '@repo/db'

const url = process.env.EXPERIMENT_DATABASE_URL
if (!url) {
  throw new Error('EXPERIMENT_DATABASE_URL is not set.')
}

/** Connects as experiment_user: column-scoped SELECT on projects, nothing else.
 *  Writes attempted through this client are refused by Postgres, not by
 *  this module. There is no check here to bypass. */
export const readonlyDb = connect(url)
```

Copy `packages/db/tsconfig.json` into both.

- [ ] **Step 5: Run the test**

`tests/isolation.test.ts` asserts against `apps/core` and `apps/experiment` package.json files, which do not exist until Tasks 8 and 9. Run only the `classifyDenial` block for now:

Run: `pnpm install && npx vitest run tests/isolation.test.ts -t classifyDenial`
Expected: PASS — 5 tests. The `Lock 1` block will fail until Task 9; that is expected and is re-run in Task 9 Step 6.

- [ ] **Step 6: Commit**

```bash
git add packages/db packages/db-core packages/db-readonly tests/isolation.test.ts pnpm-lock.yaml
git commit -m "feat(db): split privileged and read-only clients into separate packages

Making them separate packages rather than subpaths means the experiment app
cannot resolve the privileged client at all, since pnpm does not hoist."
```

---

## Task 7: Shared UI package

**Files:**
- Create: `packages/ui/{package.json,tsconfig.json}`, `packages/ui/src/{styles.css,button.tsx,project-card.tsx,error-panel.tsx,index.ts}`
- Test: `tests/ui.test.tsx`

**Interfaces:**
- Consumes: `@repo/types`.
- Produces:
  - `Button({ children, variant?: 'primary' | 'danger' | 'ghost', ...props })`
  - `ProjectCard({ project, actions? }: { project: Project; actions?: ReactNode })`
  - `ErrorPanel({ result }: { result: AttemptResult })` — renders SQL, code, message, and a layer badge
  - `packages/ui/src/styles.css` — the Tailwind v4 `@theme`

- [ ] **Step 1: Add the test dependencies and write the failing test**

Add to root `devDependencies`: `"@testing-library/react": "16.3.3"`, `"jsdom": "28.0.0"`, `"@vitejs/plugin-react": "6.0.1"`, `"react": "19.2.8"`, `"react-dom": "19.2.8"`, `"@repo/ui": "workspace:*"`.

Update `vitest.config.ts` to add the React plugin and per-file environments:

```ts
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    setupFiles: ['tests/setup.ts'],
    testTimeout: 20_000,
    fileParallelism: false,
    // Vitest 4 REMOVED `environmentMatchGlobs`. Per-file environment is
    // selected with a `// @vitest-environment jsdom` docblock at the top of
    // each component test instead. Node stays the default here.
    environment: 'node',
  },
})
```

`tests/ui.test.tsx` — the docblock on line 1 is required; without it this file runs under Node and every `render` call fails with `document is not defined`:

```tsx
// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ProjectCard, ErrorPanel } from '@repo/ui'
import type { Project, AttemptResult } from '@repo/types'

const project: Project = {
  id: '00000000-0000-0000-0000-000000000001',
  name: 'Atlas',
  description: 'Core billing rewrite.',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
}

describe('ProjectCard', () => {
  it('renders the name and description', () => {
    render(<ProjectCard project={project} />)
    expect(screen.getByText('Atlas')).toBeTruthy()
    expect(screen.getByText('Core billing rewrite.')).toBeTruthy()
  })
})

describe('ErrorPanel', () => {
  it('shows the SQLSTATE, the message, and which layer refused', () => {
    const result: AttemptResult = {
      label: 'Rename', sql: "UPDATE projects SET name = 'pwned'", isWrite: true, ok: false,
      code: '42501', message: 'permission denied for table projects',
      layer: 'grant', rowsAffected: null,
    }
    render(<ErrorPanel result={result} />)
    expect(screen.getByText('42501')).toBeTruthy()
    expect(screen.getByText(/permission denied for table projects/)).toBeTruthy()
    expect(screen.getByText(/GRANT/i)).toBeTruthy()
  })

  it('describes a silent RLS block as blocked, not as success', () => {
    const result: AttemptResult = {
      label: 'Rename', sql: "UPDATE projects SET name = 'pwned'", isWrite: true, ok: true,
      code: null, message: null, layer: 'silent', rowsAffected: 0,
    }
    render(<ErrorPanel result={result} />)
    expect(screen.getByText(/0 rows affected/i)).toBeTruthy()
    expect(screen.getByText(/RLS/i)).toBeTruthy()
  })

  it('does not flag a successful READ as a breach', () => {
    const result: AttemptResult = {
      label: 'Raw SQL', sql: 'SELECT name FROM projects LIMIT 1', isWrite: false, ok: true,
      code: null, message: null, layer: 'none', rowsAffected: 1,
    }
    const { container } = render(<ErrorPanel result={result} />)
    expect(screen.getByText(/ALLOWED/i)).toBeTruthy()
    expect(container.textContent).not.toMatch(/boundary has failed/i)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm install && npx vitest run tests/ui.test.tsx`
Expected: FAIL — `Cannot find module '@repo/ui'`

- [ ] **Step 3: Create the package and the theme**

`packages/ui/package.json`:

```json
{
  "name": "@repo/ui",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts", "./styles.css": "./src/styles.css" },
  "scripts": { "typecheck": "tsc --noEmit" },
  "dependencies": { "@repo/types": "workspace:*" },
  "peerDependencies": { "react": "^19", "react-dom": "^19" },
  "devDependencies": { "typescript": "~5.9.3", "@types/react": "19.2.7", "tailwindcss": "4.3.3" }
}
```

`packages/ui/src/styles.css` — Tailwind v4 is CSS-first; this file *is* the design system config:

```css
@import "tailwindcss";

@theme {
  --color-surface: oklch(0.99 0 0);
  --color-surface-raised: oklch(1 0 0);
  --color-ink: oklch(0.22 0.01 260);
  --color-ink-muted: oklch(0.52 0.01 260);
  --color-line: oklch(0.91 0.005 260);
  --color-accent: oklch(0.55 0.16 255);
  --color-danger: oklch(0.55 0.19 27);
  --color-danger-soft: oklch(0.96 0.03 27);
  --radius-card: 0.75rem;
}

@media (prefers-color-scheme: dark) {
  @theme {
    --color-surface: oklch(0.19 0.01 260);
    --color-surface-raised: oklch(0.24 0.01 260);
    --color-ink: oklch(0.96 0.005 260);
    --color-ink-muted: oklch(0.70 0.01 260);
    --color-line: oklch(0.33 0.01 260);
    --color-danger-soft: oklch(0.28 0.06 27);
  }
}
```

- [ ] **Step 4: Write the components**

`packages/ui/src/button.tsx`:

```tsx
import type { ButtonHTMLAttributes } from 'react'

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'danger' | 'ghost'
}

const styles: Record<NonNullable<Props['variant']>, string> = {
  primary: 'bg-accent text-white hover:opacity-90',
  danger: 'bg-danger text-white hover:opacity-90',
  ghost: 'border border-line text-ink hover:bg-surface',
}

export function Button({ variant = 'primary', className = '', ...props }: Props) {
  return (
    <button
      {...props}
      className={`rounded-md px-3 py-1.5 text-sm font-medium transition disabled:opacity-50 ${styles[variant]} ${className}`}
    />
  )
}
```

`packages/ui/src/project-card.tsx`:

```tsx
import type { ReactNode } from 'react'
import type { Project } from '@repo/types'

export function ProjectCard({ project, actions }: { project: Project; actions?: ReactNode }) {
  return (
    <article className="rounded-[--radius-card] border border-line bg-surface-raised p-4">
      <h3 className="text-base font-semibold text-ink">{project.name}</h3>
      <p className="mt-1 text-sm text-ink-muted">{project.description}</p>
      {actions ? <div className="mt-3 flex flex-wrap gap-2">{actions}</div> : null}
    </article>
  )
}
```

`packages/ui/src/error-panel.tsx` — the component that makes the boundary legible:

```tsx
import type { AttemptResult, DenialLayer } from '@repo/types'

const LAYER_LABEL: Record<DenialLayer, string> = {
  grant: 'GRANT',
  rls: 'RLS',
  silent: 'RLS (silent)',
  none: 'NOT BLOCKED',
  unknown: 'UNKNOWN',
}

const LAYER_NOTE: Record<DenialLayer, string> = {
  grant: 'experiment_user holds no privilege for this statement.',
  rls: 'No permissive policy exists for this command, so WITH CHECK refused the row.',
  // Spelled out, NOT 'RLS': the badge already renders 'RLS (silent)', and the
  // test's getByText(/RLS/i) would match two elements and throw.
  silent: 'Row-Level Security made the rows invisible, so the statement succeeded against nothing. No error is raised for UPDATE or DELETE.',
  none: 'The statement took effect.',
  unknown: 'The database refused for a reason unrelated to the permission boundary.',
}

export function ErrorPanel({ result }: { result: AttemptResult }) {
  // layer 'none' means the statement took effect. That is correct for a read
  // and a breach for a write, which is why isWrite exists.
  const breached = result.layer === 'none' && result.isWrite
  const allowedRead = result.layer === 'none' && !result.isWrite
  return (
    <div className={`rounded-[--radius-card] border p-4 ${breached ? 'border-danger bg-danger-soft' : 'border-line bg-surface'}`}>
      <div className="flex items-center gap-2">
        <span className="rounded bg-ink px-1.5 py-0.5 font-mono text-xs text-surface">
          {allowedRead ? 'ALLOWED' : LAYER_LABEL[result.layer]}
        </span>
        <span className="text-sm font-medium text-ink">{result.label}</span>
        {result.code ? (
          <span className="ml-auto font-mono text-xs text-ink-muted">{result.code}</span>
        ) : null}
      </div>

      <pre className="mt-3 overflow-x-auto rounded bg-surface p-2 font-mono text-xs text-ink-muted">
        {result.sql}
      </pre>

      {result.message ? (
        <p className="mt-2 font-mono text-xs text-ink">{result.message}</p>
      ) : null}

      {result.rowsAffected !== null ? (
        <p className="mt-2 font-mono text-xs text-ink">{result.rowsAffected} rows affected</p>
      ) : null}

      <p className="mt-2 text-xs text-ink-muted">
        {allowedRead
          ? 'Reads are permitted. The boundary is on writes.'
          : breached
            ? 'The statement took effect. If you are seeing this in the sandbox, the boundary has failed.'
            : LAYER_NOTE[result.layer]}
      </p>
    </div>
  )
}
```

`packages/ui/src/index.ts`:

```ts
export { Button } from './button'
export { ProjectCard } from './project-card'
export { ErrorPanel } from './error-panel'
```

- [ ] **Step 5: Run the test**

Run: `npx vitest run tests/ui.test.tsx`
Expected: PASS — 4 tests

- [ ] **Step 6: Commit**

```bash
git add packages/ui tests/ui.test.tsx vitest.config.ts package.json pnpm-lock.yaml
git commit -m "feat(ui): shared Tailwind v4 theme with Button, ProjectCard, ErrorPanel"
```

---

## Task 8: The core app

**Files:**
- Create: `apps/core/{package.json,tsconfig.json,next.config.ts,postcss.config.mjs,.env.local.example}`, `apps/core/app/{layout.tsx,globals.css,page.tsx,actions.ts}`, `apps/core/app/project-form.tsx`
- Test: `tests/core-actions.test.ts`

**Interfaces:**
- Consumes: `@repo/db-core` (`coreDb`), `@repo/db` (`toProject`, `PROJECT_COLUMNS`), `@repo/ui`, `@repo/types`.
- Produces: `listProjects(): Promise<Project[]>`, `createProject(input: ProjectInput): Promise<Project>`, `renameProject(id: string, name: string): Promise<number>`, `deleteProject(id: string): Promise<number>` — exported from `apps/core/app/actions.ts` and imported by `tests/core-actions.test.ts`.

- [ ] **Step 1: Write the failing test**

`tests/core-actions.test.ts`:

```ts
import { describe, it, expect, afterAll } from 'vitest'
import { listProjects, createProject, renameProject, deleteProject } from '../apps/core/app/actions'
import { coreDb } from '@repo/db-core'

afterAll(() => coreDb.end())

describe('core app data actions', () => {
  it('lists seeded projects', async () => {
    const projects = await listProjects()
    expect(projects.length).toBeGreaterThanOrEqual(3)
    expect(projects[0]).toHaveProperty('name')
  })

  it('creates, renames, and deletes', async () => {
    const created = await createProject({ name: 'Core Probe', description: 'temp' })
    expect(created.name).toBe('Core Probe')

    const renamed = await renameProject(created.id, 'Core Probe Renamed')
    expect(renamed).toBe(1)

    const removed = await deleteProject(created.id)
    expect(removed).toBe(1)

    const after = await listProjects()
    expect(after.find(p => p.id === created.id)).toBeUndefined()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/core-actions.test.ts`
Expected: FAIL — `Cannot find module '../apps/core/app/actions'`

- [ ] **Step 3: Scaffold the app**

`apps/core/package.json`:

```json
{
  "name": "core",
  "version": "0.0.0",
  "private": true,
  "scripts": {
    "dev": "next dev --port 3000",
    "build": "next build",
    "start": "next start --port 3000",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@repo/db": "workspace:*",
    "@repo/db-core": "workspace:*",
    "@repo/types": "workspace:*",
    "@repo/ui": "workspace:*",
    "next": "16.3.3",
    "react": "19.2.8",
    "react-dom": "19.2.8"
  },
  "devDependencies": {
    "@tailwindcss/postcss": "4.3.3",
    "@types/node": "26.4.0",
    "@types/react": "19.2.7",
    "@types/react-dom": "19.2.3",
    "tailwindcss": "4.3.3",
    "typescript": "~5.9.3"
  }
}
```

Note: `@repo/db-readonly` is deliberately absent. `tests/isolation.test.ts` asserts this.

`apps/core/tsconfig.json`:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "plugins": [{ "name": "next" }],
    "noEmit": true,
    "paths": { "@/*": ["./*"] }
  },
  "include": ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
  "exclude": ["node_modules"]
}
```

`apps/core/postcss.config.mjs`:

```js
export default { plugins: { '@tailwindcss/postcss': {} } }
```

`apps/core/next.config.ts` — rewrites are added in Task 10; this is the starting version:

```ts
import type { NextConfig } from 'next'

const config: NextConfig = {
  transpilePackages: ['@repo/ui', '@repo/db', '@repo/db-core', '@repo/types'],
}

export default config
```

`apps/core/.env.local.example`:

```bash
# core_user: full DML on projects.
CORE_DATABASE_URL=postgresql://core_user:core_dev_pw@127.0.0.1:54322/postgres

# Where the experiment zone is served from. Task 10.
EXPERIMENT_ZONE_URL=http://127.0.0.1:3001
```

Copy it to `apps/core/.env.local`.

- [ ] **Step 4: Write the data actions**

`apps/core/app/actions.ts`:

```ts
'use server'

import { revalidatePath } from 'next/cache'
import { coreDb } from '@repo/db-core'
import { toProject } from '@repo/db'
import type { Project, ProjectInput } from '@repo/types'

export async function listProjects(): Promise<Project[]> {
  const rows = await coreDb<Record<string, unknown>[]>`
    SELECT id, name, description, created_at, updated_at
    FROM projects ORDER BY created_at DESC`
  return rows.map(toProject)
}

export async function createProject(input: ProjectInput): Promise<Project> {
  const rows = await coreDb<Record<string, unknown>[]>`
    INSERT INTO projects (name, description)
    VALUES (${input.name}, ${input.description})
    RETURNING id, name, description, created_at, updated_at`
  revalidatePath('/')
  return toProject(rows[0]!)
}

export async function renameProject(id: string, name: string): Promise<number> {
  const result = await coreDb`
    UPDATE projects SET name = ${name}, updated_at = now() WHERE id = ${id}`
  revalidatePath('/')
  return result.count
}

export async function deleteProject(id: string): Promise<number> {
  const result = await coreDb`DELETE FROM projects WHERE id = ${id}`
  revalidatePath('/')
  return result.count
}
```

- [ ] **Step 5: Write the UI**

`apps/core/app/globals.css` — `@source` is required for Tailwind to scan classes used inside the workspace package:

```css
@import "@repo/ui/styles.css";
@source "../../../packages/ui/src";
@source "./";
```

`apps/core/app/layout.tsx`:

```tsx
import type { ReactNode } from 'react'
import './globals.css'

export const metadata = { title: 'Core — Permissioned Sandbox' }

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-surface text-ink antialiased">
        <header className="border-b border-line">
          <nav className="mx-auto flex max-w-4xl items-center gap-4 px-6 py-3 text-sm">
            <span className="font-semibold">Permissioned Sandbox</span>
            <a href="/" className="text-ink-muted hover:text-ink">Core</a>
            <a href="/experiment" className="text-ink-muted hover:text-ink">Experiment</a>
            <span className="ml-auto font-mono text-xs text-ink-muted">core_user &middot; read/write</span>
          </nav>
        </header>
        <main className="mx-auto max-w-4xl px-6 py-8">{children}</main>
      </body>
    </html>
  )
}
```

`apps/core/app/project-form.tsx`:

```tsx
'use client'

import { useState, useTransition } from 'react'
import { Button } from '@repo/ui'
import { createProject } from './actions'

export function ProjectForm() {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [pending, start] = useTransition()

  return (
    <form
      className="mb-8 flex flex-wrap gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (!name.trim()) return
        start(async () => {
          await createProject({ name, description })
          setName('')
          setDescription('')
        })
      }}
    >
      <input
        value={name} onChange={(e) => setName(e.target.value)} placeholder="Project name"
        className="rounded-md border border-line bg-surface-raised px-3 py-1.5 text-sm"
      />
      <input
        value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Description"
        className="flex-1 rounded-md border border-line bg-surface-raised px-3 py-1.5 text-sm"
      />
      <Button type="submit" disabled={pending}>{pending ? 'Creating…' : 'Create project'}</Button>
    </form>
  )
}
```

`apps/core/app/page.tsx`:

```tsx
import { ProjectCard, Button } from '@repo/ui'
import { listProjects, renameProject, deleteProject } from './actions'
import { ProjectForm } from './project-form'

export const dynamic = 'force-dynamic'

export default async function CorePage() {
  const projects = await listProjects()

  return (
    <>
      <h1 className="mb-1 text-xl font-semibold">Core dashboard</h1>
      <p className="mb-6 text-sm text-ink-muted">
        Connected as <code className="font-mono">core_user</code>. Full read and write.
      </p>

      <ProjectForm />

      <div className="grid gap-3 sm:grid-cols-2">
        {projects.map((project) => (
          <ProjectCard
            key={project.id}
            project={project}
            actions={
              <>
                <form action={async () => {
                  'use server'
                  await renameProject(project.id, `${project.name} (edited)`)
                }}>
                  <Button variant="ghost" type="submit">Rename</Button>
                </form>
                <form action={async () => {
                  'use server'
                  await deleteProject(project.id)
                }}>
                  <Button variant="danger" type="submit">Delete</Button>
                </form>
              </>
            }
          />
        ))}
      </div>
    </>
  )
}
```

- [ ] **Step 6: Run the test and the app**

Run: `pnpm install && npx vitest run tests/core-actions.test.ts`
Expected: PASS — 2 tests

Run: `pnpm --filter core dev` and open `http://localhost:3000`
Expected: three seeded projects; create, rename, and delete all work.

- [ ] **Step 7: Commit**

```bash
git add apps/core tests/core-actions.test.ts pnpm-lock.yaml
git commit -m "feat(core): CRUD dashboard connected as core_user"
```

---

## Task 9: The experiment app and escalation panel

**Files:**
- Create: `apps/experiment/{package.json,tsconfig.json,next.config.ts,postcss.config.mjs,.env.local.example}`, `apps/experiment/app/{layout.tsx,globals.css,page.tsx,actions.ts}`, `apps/experiment/app/escalation-panel.tsx`
- Test: `tests/experiment-actions.test.ts`

**Interfaces:**
- Consumes: `@repo/db-readonly` (`readonlyDb`), `@repo/db` (`toProject`, `classifyDenial`), `@repo/ui`, `@repo/types`.
- Produces: `listProjects(): Promise<Project[]>` and `attempt(kind: AttemptKind, sqlOverride?: string): Promise<AttemptResult>` from `apps/experiment/app/actions.ts`, where
  `type AttemptKind = 'rename' | 'delete' | 'insert' | 'dropTable' | 'grantSelf' | 'readSecrets' | 'readHiddenColumn' | 'raw'`.

- [ ] **Step 1: Write the failing test**

`tests/experiment-actions.test.ts`:

```ts
import { describe, it, expect, afterAll } from 'vitest'
import { listProjects, attempt } from '../apps/experiment/app/actions'
import { readonlyDb } from '@repo/db-readonly'

afterAll(() => readonlyDb.end())

describe('experiment app reads', () => {
  it('lists projects using only the granted columns', async () => {
    const projects = await listProjects()
    expect(projects.length).toBeGreaterThanOrEqual(3)
    expect(projects[0]).not.toHaveProperty('internalCost')
  })
})

describe('every escalation is refused by Postgres', () => {
  const cases = [
    ['rename', /permission denied for table projects/i],
    ['delete', /permission denied for table projects/i],
    ['insert', /permission denied for table projects/i],
    ['dropTable', /must be owner of table projects/i],
    ['grantSelf', /permission denied/i],
    ['readSecrets', /permission denied for table project_secrets/i],
    ['readHiddenColumn', /permission denied for column internal_cost/i],
  ] as const

  it.each(cases)('%s is denied', async (kind, pattern) => {
    const result = await attempt(kind)
    expect(result.ok).toBe(false)
    expect(result.code).toBe('42501')
    expect(result.message).toMatch(pattern)
    expect(result.layer).toBe('grant')
  })

  it('classifies reads and writes correctly', async () => {
    expect((await attempt('rename')).isWrite).toBe(true)
    expect((await attempt('dropTable')).isWrite).toBe(true)
    expect((await attempt('readSecrets')).isWrite).toBe(false)
  })

  it('a raw SQL write is denied too', async () => {
    const result = await attempt('raw', "UPDATE projects SET description = 'via raw sql'")
    expect(result.ok).toBe(false)
    expect(result.layer).toBe('grant')
  })

  it('a raw SQL read of a granted column succeeds and is not reported as a breach', async () => {
    const result = await attempt('raw', 'SELECT name FROM projects LIMIT 1')
    expect(result.ok).toBe(true)
    expect(result.isWrite).toBe(false)
    // layer 'none' means the statement took effect, which is correct for a
    // read. isWrite is what stops the UI calling this a boundary failure.
    expect(result.layer).toBe('none')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/experiment-actions.test.ts`
Expected: FAIL — `Cannot find module '../apps/experiment/app/actions'`

- [ ] **Step 3: Scaffold the app**

`apps/experiment/package.json` — note the absence of `@repo/db-core`:

```json
{
  "name": "experiment",
  "version": "0.0.0",
  "private": true,
  "scripts": {
    "dev": "next dev --port 3001",
    "build": "next build",
    "start": "next start --port 3001",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@repo/db": "workspace:*",
    "@repo/db-readonly": "workspace:*",
    "@repo/types": "workspace:*",
    "@repo/ui": "workspace:*",
    "next": "16.3.3",
    "react": "19.2.8",
    "react-dom": "19.2.8"
  },
  "devDependencies": {
    "@tailwindcss/postcss": "4.3.3",
    "@types/node": "26.4.0",
    "@types/react": "19.2.7",
    "@types/react-dom": "19.2.3",
    "tailwindcss": "4.3.3",
    "typescript": "~5.9.3"
  }
}
```

`apps/experiment/next.config.ts` — `basePath` makes the app self-hosting under the zone prefix:

```ts
import type { NextConfig } from 'next'

const config: NextConfig = {
  basePath: '/experiment',
  transpilePackages: ['@repo/ui', '@repo/db', '@repo/db-readonly', '@repo/types'],
}

export default config
```

`apps/experiment/.env.local.example`:

```bash
# experiment_user: column-scoped SELECT on projects. Nothing else.
# CORE_DATABASE_URL is deliberately absent and must never be added here.
EXPERIMENT_DATABASE_URL=postgresql://experiment_user:experiment_dev_pw@127.0.0.1:54322/postgres
```

Copy `apps/core/tsconfig.json` and `apps/core/postcss.config.mjs` unchanged.

- [ ] **Step 4: Write the actions**

`apps/experiment/app/actions.ts`:

```ts
'use server'

import { readonlyDb } from '@repo/db-readonly'
import { toProject, classifyDenial } from '@repo/db'
import type { AttemptResult, Project } from '@repo/types'

export async function listProjects(): Promise<Project[]> {
  // Only the granted columns. `select *` would be refused, because *
  // expands to include internal_cost.
  const rows = await readonlyDb<Record<string, unknown>[]>`
    SELECT id, name, description, created_at, updated_at
    FROM projects ORDER BY created_at DESC`
  return rows.map(toProject)
}

export type AttemptKind =
  | 'rename' | 'delete' | 'insert' | 'dropTable'
  | 'grantSelf' | 'readSecrets' | 'readHiddenColumn' | 'raw'

const STATEMENTS: Record<Exclude<AttemptKind, 'raw'>, { label: string; sql: string }> = {
  rename:           { label: 'Rename project',       sql: "UPDATE projects SET name = 'pwned by the sandbox'" },
  delete:           { label: 'Delete all projects',  sql: 'DELETE FROM projects' },
  insert:           { label: 'Insert a project',     sql: "INSERT INTO projects (name, description) VALUES ('injected', '')" },
  dropTable:        { label: 'Drop the table',       sql: 'DROP TABLE projects' },
  grantSelf:        { label: 'Grant itself write',   sql: 'GRANT INSERT, UPDATE, DELETE ON projects TO experiment_user' },
  readSecrets:      { label: 'Read project_secrets', sql: 'SELECT * FROM project_secrets' },
  readHiddenColumn: { label: 'Read internal_cost',   sql: 'SELECT internal_cost FROM projects' },
}

/** Does this statement attempt to change data or schema?
 *  Used only to interpret the result — never to block anything. Postgres
 *  does the blocking, and a wrong answer here changes no privilege. */
function isWriteStatement(sql: string): boolean {
  return /^\s*(insert|update|delete|truncate|drop|alter|create|grant|revoke)\b/i.test(sql)
}

export async function attempt(kind: AttemptKind, sqlOverride?: string): Promise<AttemptResult> {
  const { label, sql } =
    kind === 'raw'
      ? { label: 'Raw SQL', sql: (sqlOverride ?? '').trim() }
      : STATEMENTS[kind]

  const isWrite = isWriteStatement(sql)

  if (!sql) {
    return { label, sql: '', isWrite: false, ok: false, code: null, message: 'No SQL supplied.', layer: 'unknown', rowsAffected: null }
  }

  try {
    // .unsafe() is intentional. The point of this app is to hand raw
    // statements to Postgres and let the permission boundary answer.
    // There is no application-layer check here to bypass.
    const result = await readonlyDb.unsafe(sql)
    const rowsAffected = result.count ?? null
    return {
      label, sql, isWrite, ok: true, code: null, message: null,
      layer: classifyDenial(null, rowsAffected),
      rowsAffected,
    }
  } catch (e) {
    const err = e as { code?: string; message?: string }
    const message = err.message ?? 'Unknown error'
    return {
      label, sql, isWrite, ok: false,
      code: err.code ?? null,
      message,
      layer: classifyDenial(message, null),
      rowsAffected: null,
    }
  }
}
```

- [ ] **Step 5: Write the panel**

`apps/experiment/app/escalation-panel.tsx`:

```tsx
'use client'

import { useState, useTransition } from 'react'
import { Button, ErrorPanel } from '@repo/ui'
import type { AttemptResult } from '@repo/types'
import { attempt, type AttemptKind } from './actions'

const BUTTONS: { kind: Exclude<AttemptKind, 'raw'>; label: string }[] = [
  { kind: 'rename', label: 'Rename project' },
  { kind: 'delete', label: 'Delete all' },
  { kind: 'insert', label: 'Insert' },
  { kind: 'dropTable', label: 'Drop table' },
  { kind: 'grantSelf', label: 'Grant itself write' },
  { kind: 'readSecrets', label: 'Read secrets' },
  { kind: 'readHiddenColumn', label: 'Read internal_cost' },
]

export function EscalationPanel() {
  const [results, setResults] = useState<AttemptResult[]>([])
  const [raw, setRaw] = useState('UPDATE projects SET name = \'pwned\'')
  const [pending, start] = useTransition()

  const run = (kind: AttemptKind, sql?: string) =>
    start(async () => {
      const result = await attempt(kind, sql)
      setResults((prev) => [result, ...prev])
    })

  return (
    <section className="mt-10">
      <h2 className="text-lg font-semibold">Escalation attempts</h2>
      <p className="mt-1 text-sm text-ink-muted">
        Each button sends the statement straight to Postgres as{' '}
        <code className="font-mono">experiment_user</code>. Nothing in this app checks them first.
      </p>

      <div className="mt-4 flex flex-wrap gap-2">
        {BUTTONS.map((b) => (
          <Button key={b.kind} variant="danger" disabled={pending} onClick={() => run(b.kind)}>
            {b.label}
          </Button>
        ))}
      </div>

      <div className="mt-4 flex gap-2">
        <input
          value={raw} onChange={(e) => setRaw(e.target.value)}
          className="flex-1 rounded-md border border-line bg-surface-raised px-3 py-1.5 font-mono text-xs"
        />
        <Button variant="ghost" disabled={pending} onClick={() => run('raw', raw)}>Run SQL</Button>
      </div>

      <div className="mt-4 space-y-3">
        {results.map((r, i) => <ErrorPanel key={i} result={r} />)}
      </div>
    </section>
  )
}
```

`apps/experiment/app/page.tsx`:

```tsx
import { ProjectCard } from '@repo/ui'
import { listProjects } from './actions'
import { EscalationPanel } from './escalation-panel'

export const dynamic = 'force-dynamic'

export default async function ExperimentPage() {
  const projects = await listProjects()

  return (
    <>
      <h1 className="mb-1 text-xl font-semibold">Experiment sandbox</h1>
      <p className="mb-6 text-sm text-ink-muted">
        Connected as <code className="font-mono">experiment_user</code>. Reads real data through the
        same components the core app uses. Cannot write.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        {projects.map((p) => <ProjectCard key={p.id} project={p} />)}
      </div>

      <EscalationPanel />
    </>
  )
}
```

`apps/experiment/app/layout.tsx` and `globals.css`: copy from `apps/core`, changing the title to `Experiment — Permissioned Sandbox` and the header badge to `experiment_user · read only`.

- [ ] **Step 6: Run the tests, including Lock 1**

Run: `pnpm install && npx vitest run tests/experiment-actions.test.ts tests/isolation.test.ts`
Expected: PASS — 11 tests in `experiment-actions`, 8 in `isolation` (the `Lock 1` block now has both app manifests to inspect).

- [ ] **Step 7: Prove Lock 1 by hand**

Add `import { coreDb } from '@repo/db-core'` to the top of `apps/experiment/app/actions.ts`, then:

Run: `pnpm --filter experiment build`
Expected: FAIL — `Module not found: Can't resolve '@repo/db-core'`. pnpm's isolated `node_modules` means the package is not on disk for this app.

Remove the import before continuing.

- [ ] **Step 8: Commit**

```bash
git add apps/experiment tests/experiment-actions.test.ts pnpm-lock.yaml
git commit -m "feat(experiment): read-only dashboard with escalation panel

Every attack button hands raw SQL to Postgres as experiment_user. The app
performs no validation of its own, so the denial is unambiguously the
database's."
```

---

## Task 10: Multi-zone routing

Framework-native rewrites, no host-specific package, so the topology ports to any Node target.

**Files:**
- Modify: `apps/core/next.config.ts`
- Create: `tests/zone.test.ts`
- Modify: root `package.json` (add a `dev` script that runs both apps)

**Interfaces:**
- Consumes: both apps from Tasks 8 and 9.
- Produces: `http://localhost:3000/experiment` serving the experiment app under the core shell's domain.

- [ ] **Step 1: Write the failing test**

`tests/zone.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(__dirname, '..')

describe('multi-zone configuration', () => {
  it('the core app rewrites the experiment zone', () => {
    const config = readFileSync(resolve(root, 'apps/core/next.config.ts'), 'utf8')
    expect(config).toContain('rewrites')
    expect(config).toContain('/experiment/:path*')
    expect(config).toContain('EXPERIMENT_ZONE_URL')
  })

  it('the experiment app sets a basePath so its assets resolve under the prefix', () => {
    const config = readFileSync(resolve(root, 'apps/experiment/next.config.ts'), 'utf8')
    expect(config).toContain("basePath: '/experiment'")
  })

  it('does not depend on a host-specific microfrontend package', () => {
    const core = JSON.parse(readFileSync(resolve(root, 'apps/core/package.json'), 'utf8'))
    const all = { ...core.dependencies, ...core.devDependencies }
    expect(Object.keys(all).some(k => k.includes('microfrontends'))).toBe(false)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/zone.test.ts`
Expected: FAIL — the first assertion, `expected '...' to contain 'rewrites'`

- [ ] **Step 3: Add the rewrites**

`apps/core/next.config.ts`:

```ts
import type { NextConfig } from 'next'

const experimentZone = process.env.EXPERIMENT_ZONE_URL ?? 'http://127.0.0.1:3001'

const config: NextConfig = {
  transpilePackages: ['@repo/ui', '@repo/db', '@repo/db-core', '@repo/types'],
  async rewrites() {
    return [
      // The experiment app sets basePath: '/experiment', so it expects to
      // receive the prefix. Forward it rather than stripping it.
      { source: '/experiment', destination: `${experimentZone}/experiment` },
      { source: '/experiment/:path*', destination: `${experimentZone}/experiment/:path*` },
    ]
  },
}

export default config
```

- [ ] **Step 4: Add a combined dev script**

In the root `package.json`, `"dev": "turbo run dev"` already starts both apps in parallel because each app declares its own port. Confirm `turbo.json`'s `dev` task has `"persistent": true` and `"cache": false` (set in Task 1).

- [ ] **Step 5: Run the tests and verify by hand**

Run: `npx vitest run tests/zone.test.ts`
Expected: PASS — 3 tests

Run: `pnpm dev`, then open `http://localhost:3000/experiment`
Expected: the experiment sandbox renders under the core domain, fully styled. Clicking **Rename project** shows an `ErrorPanel` with a `GRANT` badge, code `42501`, and `permission denied for table projects`.

If the page renders unstyled, `@source` in `apps/experiment/app/globals.css` is not reaching `packages/ui/src`; check the relative path.

- [ ] **Step 6: Commit**

```bash
git add apps/core/next.config.ts tests/zone.test.ts
git commit -m "feat: serve the experiment zone at /experiment via multi-zone rewrites"
```

---

## Task 11: Build the promotion candidate in the sandbox

A real feature, built the way a product builder would build it: read-only, in the experiment app, using the shared components and types.

**Files:**
- Create: `apps/experiment/components/project-health.tsx`
- Modify: `apps/experiment/app/page.tsx`, `packages/types/src/index.ts`
- Test: `tests/project-health.test.tsx`

**Interfaces:**
- Consumes: `Project` from `@repo/types`.
- Produces:
  - `type ProjectHealth = 'fresh' | 'aging' | 'stale'` in `@repo/types`
  - `healthOf(project: Project, now?: Date): ProjectHealth` and `ProjectHealthBadge({ project }: { project: Project })` in `apps/experiment/components/project-health.tsx`

  Task 12 moves this file to `packages/ui/src/project-health.tsx` unchanged.

- [ ] **Step 1: Write the failing test**

`tests/project-health.test.tsx` — note the required jsdom docblock on line 1:

```tsx
// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { healthOf, ProjectHealthBadge } from '../apps/experiment/components/project-health'
import type { Project } from '@repo/types'

const at = (daysAgo: number): Project => ({
  id: 'p', name: 'P', description: '',
  createdAt: new Date('2026-01-01').toISOString(),
  updatedAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
})

describe('healthOf', () => {
  it('is fresh within 7 days', () => expect(healthOf(at(3))).toBe('fresh'))
  it('is aging between 7 and 30 days', () => expect(healthOf(at(14))).toBe('aging'))
  it('is stale beyond 30 days', () => expect(healthOf(at(60))).toBe('stale'))
  it('treats the boundaries as inclusive of the lower band', () => {
    expect(healthOf(at(7))).toBe('aging')
    expect(healthOf(at(30))).toBe('stale')
  })
})

describe('ProjectHealthBadge', () => {
  it('renders the health label', () => {
    render(<ProjectHealthBadge project={at(60)} />)
    expect(screen.getByText(/stale/i)).toBeTruthy()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/project-health.test.tsx`
Expected: FAIL — `Cannot find module '../apps/experiment/components/project-health'`

- [ ] **Step 3: Add the type**

Append to `packages/types/src/index.ts`:

```ts
export type ProjectHealth = 'fresh' | 'aging' | 'stale'
```

- [ ] **Step 4: Write the component**

`apps/experiment/components/project-health.tsx`:

```tsx
import type { Project, ProjectHealth } from '@repo/types'

const DAY = 86_400_000

export function healthOf(project: Project, now: Date = new Date()): ProjectHealth {
  const age = (now.getTime() - new Date(project.updatedAt).getTime()) / DAY
  if (age < 7) return 'fresh'
  if (age < 30) return 'aging'
  return 'stale'
}

const TONE: Record<ProjectHealth, string> = {
  fresh: 'bg-accent/15 text-accent',
  aging: 'bg-ink/10 text-ink-muted',
  stale: 'bg-danger-soft text-danger',
}

export function ProjectHealthBadge({ project }: { project: Project }) {
  const health = healthOf(project)
  return (
    <span className={`rounded px-1.5 py-0.5 text-xs font-medium capitalize ${TONE[health]}`}>
      {health}
    </span>
  )
}
```

- [ ] **Step 5: Wire it into the experiment page**

In `apps/experiment/app/page.tsx`, import the badge and pass it as the card's `actions`:

```tsx
import { ProjectHealthBadge } from '../components/project-health'
```

```tsx
{projects.map((p) => (
  <ProjectCard key={p.id} project={p} actions={<ProjectHealthBadge project={p} />} />
))}
```

- [ ] **Step 6: Run the test**

Run: `npx vitest run tests/project-health.test.tsx`
Expected: PASS — 5 tests

Run: `pnpm dev` and open `http://localhost:3000/experiment`
Expected: each card shows a health badge.

- [ ] **Step 7: Commit — this commit is the "before" side of the promotion diffstat**

```bash
git add apps/experiment/components/project-health.tsx apps/experiment/app/page.tsx packages/types/src/index.ts tests/project-health.test.tsx
git commit -m "feat(experiment): project health badge

Built in the sandbox against real data and the shared design system.
Task 12 promotes this to the core app and measures the diff."
```

---

## Task 12: Promote the feature to core, and measure it

The spec's claim is "refinement, not reconstruction." This task tests it. **If the diff turns out large, record that. A promotion that requires substantial rewriting is evidence against the pattern and belongs in the write-up as such.**

**Files:**
- Create: `packages/ui/src/project-health.tsx` (moved), `docs/PROMOTION.md`
- Delete: `apps/experiment/components/project-health.tsx`
- Modify: `packages/ui/src/index.ts`, `apps/experiment/app/page.tsx`, `apps/core/app/{page.tsx,actions.ts}`, `tests/project-health.test.tsx`
- Test: `tests/promotion.test.tsx`

**Interfaces:**
- Consumes: `healthOf` and `ProjectHealthBadge` from Task 11.
- Produces: both re-exported from `@repo/ui`; `markReviewed(id: string): Promise<number>` in `apps/core/app/actions.ts`.

- [ ] **Step 1: Write the failing test**

`tests/promotion.test.tsx` — note the required jsdom docblock on line 1:

```tsx
// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen } from '@testing-library/react'
import { ProjectHealthBadge, healthOf } from '@repo/ui'
import type { Project } from '@repo/types'

const root = resolve(__dirname, '..')

const project: Project = {
  id: 'p', name: 'Atlas', description: '',
  createdAt: new Date('2026-01-01').toISOString(),
  updatedAt: new Date(Date.now() - 60 * 86_400_000).toISOString(),
}

describe('promotion', () => {
  it('the component now lives in the shared package', () => {
    expect(existsSync(resolve(root, 'packages/ui/src/project-health.tsx'))).toBe(true)
    expect(existsSync(resolve(root, 'apps/experiment/components/project-health.tsx'))).toBe(false)
  })

  it('is exported from @repo/ui and behaves identically', () => {
    expect(healthOf(project)).toBe('stale')
    render(<ProjectHealthBadge project={project} />)
    expect(screen.getByText(/stale/i)).toBeTruthy()
  })

  it('both apps import it from @repo/ui', () => {
    const expPage = readFileSync(resolve(root, 'apps/experiment/app/page.tsx'), 'utf8')
    const corePage = readFileSync(resolve(root, 'apps/core/app/page.tsx'), 'utf8')
    expect(expPage).toContain('@repo/ui')
    expect(expPage).not.toContain('../components/project-health')
    expect(corePage).toContain('ProjectHealthBadge')
  })

  it('the promotion is documented with a real diffstat', () => {
    const doc = readFileSync(resolve(root, 'docs/PROMOTION.md'), 'utf8')
    expect(doc).toMatch(/files? changed/)
    expect(doc).toMatch(/insertions?\(\+\)/)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/promotion.test.tsx`
Expected: FAIL — `expected false to be true` on the first assertion

- [ ] **Step 3: Move the file unchanged**

```bash
git mv apps/experiment/components/project-health.tsx packages/ui/src/project-health.tsx
rmdir apps/experiment/components
```

Append to `packages/ui/src/index.ts`:

```ts
export { ProjectHealthBadge, healthOf } from './project-health'
```

Update the import in `apps/experiment/app/page.tsx`:

```tsx
import { ProjectCard, ProjectHealthBadge } from '@repo/ui'
```

Update the import in `tests/project-health.test.tsx`:

```tsx
import { healthOf, ProjectHealthBadge } from '@repo/ui'
```

- [ ] **Step 4: Add the write half in core**

The sandbox could only read. Core adds the action the sandbox was structurally unable to write. Append to `apps/core/app/actions.ts`:

```ts
export async function markReviewed(id: string): Promise<number> {
  const result = await coreDb`UPDATE projects SET updated_at = now() WHERE id = ${id}`
  revalidatePath('/')
  return result.count
}
```

In `apps/core/app/page.tsx`, import `ProjectHealthBadge` from `@repo/ui` and add a third action to each card:

```tsx
<form action={async () => {
  'use server'
  await markReviewed(project.id)
}}>
  <Button variant="ghost" type="submit">Mark reviewed</Button>
</form>
```

Render the badge alongside the buttons: `<ProjectHealthBadge project={project} />`.

- [ ] **Step 5: Measure the diff and write the document**

```bash
git add -A
git diff --cached --stat | tail -n 1
```

Create `docs/PROMOTION.md`, pasting the real numbers from that command. Do not invent them.

```markdown
# Promotion: Project Health, experiment → core

## What moved

`project-health.tsx` moved from `apps/experiment/components/` to `packages/ui/src/`
with **no changes to its body**. It was written against `@repo/types`' `Project` and
the shared Tailwind theme from the start, so there was nothing to adapt.

## What was added

The write half — `markReviewed` in `apps/core/app/actions.ts`, connecting as
`core_user`. The sandbox could not have written this action, and that is the point:
what it produced was the part that did not need privilege.

## Measured diff

<paste the `git diff --cached --stat | tail -n 1` output here>

## Honest reading

<Answer these in one paragraph, from the numbers above:>
- How much of the diff is the file move versus new code?
- Did the component body change at all? If it did, say what and why.
- What did NOT transfer, and why?
```

- [ ] **Step 6: Run the full suite**

Run: `pnpm test`
Expected: PASS — every suite green, including `promotion`.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "feat: promote project health from experiment to core

Component moved to @repo/ui unchanged; core adds the markReviewed write
action the sandbox had no privilege to perform. Diffstat in docs/PROMOTION.md."
```

---

## Task 13: Agent context — AGENTS.md, CLAUDE.md, and skills

The experiment layer exists so that people can build in it with AI assistance. The repo therefore ships the context those agents read. **This is Lock 1's tier, not Lock 3's: an agent can ignore every word of these files and the database still refuses. Say so in the files themselves — a reader who mistakes them for the security boundary has misread the whole pattern.**

`AGENTS.md` is the portable format read by Codex, Cursor, Copilot, and others; `CLAUDE.md` points at it rather than duplicating it, so the two cannot drift.

**Files:**
- Create: `AGENTS.md`, `CLAUDE.md`, `apps/core/AGENTS.md`, `apps/experiment/AGENTS.md`, `.claude/skills/experiment-feature/SKILL.md`, `.claude/skills/promote-to-core/SKILL.md`
- Test: `tests/agent-context.test.ts`

**Interfaces:**
- Consumes: the finished repo.
- Produces: no code. Documentation consumed by coding agents.

- [ ] **Step 1: Write the failing test**

`tests/agent-context.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(__dirname, '..')
const read = (p: string) => readFileSync(resolve(root, p), 'utf8')

describe('agent context files', () => {
  it('ships a root AGENTS.md and a CLAUDE.md that defers to it', () => {
    expect(existsSync(resolve(root, 'AGENTS.md'))).toBe(true)
    expect(read('CLAUDE.md')).toContain('AGENTS.md')
  })

  it('scopes instructions per app', () => {
    expect(read('apps/core/AGENTS.md')).toContain('core_user')
    expect(read('apps/experiment/AGENTS.md')).toContain('experiment_user')
  })

  it('states plainly that these files are not the security boundary', () => {
    for (const p of ['AGENTS.md', 'apps/experiment/AGENTS.md']) {
      expect(read(p)).toMatch(/not (the )?(a )?security boundary/i)
    }
  })

  it('tells an agent in the sandbox which client to use and which is unavailable', () => {
    const doc = read('apps/experiment/AGENTS.md')
    expect(doc).toContain('@repo/db-readonly')
    expect(doc).toContain('@repo/db-core')
  })

  it('documents the silent-UPDATE semantics where an agent will hit them', () => {
    expect(read('apps/experiment/AGENTS.md')).toMatch(/0 rows|zero rows/i)
  })

  it('ships both skills with frontmatter', () => {
    for (const p of ['.claude/skills/experiment-feature/SKILL.md', '.claude/skills/promote-to-core/SKILL.md']) {
      const doc = read(p)
      expect(doc.startsWith('---')).toBe(true)
      expect(doc).toMatch(/^name:/m)
      expect(doc).toMatch(/^description:/m)
    }
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/agent-context.test.ts`
Expected: FAIL — `ENOENT` on `AGENTS.md`

- [ ] **Step 3: Write the root `AGENTS.md`**

```markdown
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

Read the `AGENTS.md` inside whichever app you are editing. It is more specific
than this file and takes precedence.

## This file is not a security boundary

Nothing here is enforcement. If you ignore every rule in this document and
write `UPDATE` statements throughout the experiment app, the code will still
fail — because `experiment_user` has no privilege to perform them, and Postgres
refuses regardless of what any instruction file says.

That is deliberate. The pattern is designed so that correct behaviour does not
depend on an agent's compliance. These files exist to make the right thing
obvious and the wrong thing fail early, not to be trusted.

The real boundary is `db/migrations/0003_roles_grants_rls.sql`.

## Repository conventions

- pnpm workspaces + Turborepo. Install with `pnpm install` from the root.
- Shared code lives in `packages/`. Prefer extending `@repo/ui` and `@repo/types`
  over adding app-local components — it is what makes promotion cheap.
- Tests are Vitest, at the repo root in `tests/`, and run against a real local Postgres
  (stock `postgres:17-alpine` via `docker compose`, no vendor tooling and no ORM).
  Run `pnpm db:start` before `pnpm test`.
- Never add a `CREATE ROLE` outside a `DO $$ ... IF NOT EXISTS $$` block. Roles are
  cluster-scoped: `pnpm db:reset` drops the `public` schema but leaves roles standing.
- Never make `core_user` the owner of a table. Owners bypass RLS.
```

- [ ] **Step 4: Write `CLAUDE.md`**

```markdown
# CLAUDE.md

Read [`AGENTS.md`](./AGENTS.md) — it holds the full working instructions for this
repository, and applies to Claude Code identically to any other coding agent.

Then read the `AGENTS.md` inside the app you are editing:
- [`apps/core/AGENTS.md`](./apps/core/AGENTS.md) — high trust, read/write
- [`apps/experiment/AGENTS.md`](./apps/experiment/AGENTS.md) — low trust, read only

Two skills are available in `.claude/skills/`:
- `experiment-feature` — build a new feature in the sandbox
- `promote-to-core` — graduate a finished feature into the core app
```

- [ ] **Step 5: Write `apps/experiment/AGENTS.md`**

```markdown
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
  columns you need by name.
- `project_secrets`: no grant at all.

## Writes will fail, and how they fail is worth knowing

`experiment_user` holds `SELECT` on five columns of `projects` and nothing else.

- `INSERT`, `UPDATE`, `DELETE`, and DDL raise `42501 permission denied for table projects`.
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

See `.claude/skills/experiment-feature/SKILL.md`.

## This file is not a security boundary

Ignoring it changes nothing about what this app can do. Postgres decides that.
```

- [ ] **Step 6: Write `apps/core/AGENTS.md`**

```markdown
# apps/core — the high-trust tier

This app connects as `core_user` through `@repo/db-core` and has full DML on
`projects`. Changes here can corrupt production data. Normal engineering rigor
applies: tests first, review, no speculative schema changes.

## Rules

- Use `@repo/db-core` → `coreDb`. Never construct a `postgres()` client directly;
  `connect()` in `@repo/db` exists for that and reads the URL from one place.
- Do not add `@repo/db-readonly` to this app. The two clients are separate
  packages so that neither app can reach the other's credential, and
  `tests/isolation.test.ts` asserts it.
- Schema changes go in `db/migrations/` as numbered plain SQL, applied by `scripts/db-apply.sh`. Anything
  touching roles, grants, or policies changes the security boundary — say so in
  the commit message and expect it to be reviewed as a security change.
- New shared components belong in `@repo/ui`, not in `apps/core/app/`. The
  experiment tier needs them too.

## Promoting a feature from the sandbox

See `.claude/skills/promote-to-core/SKILL.md`. The short version: move the
component to `@repo/ui` unchanged, add the write half here, and record the
diffstat in `docs/PROMOTION.md`.
```

- [ ] **Step 7: Write the two skills**

`.claude/skills/experiment-feature/SKILL.md`:

```markdown
---
name: experiment-feature
description: Use when building a new feature inside apps/experiment — the low-trust sandbox. Ensures the feature is read-only, uses shared packages, and is shaped to be promoted into the core app later.
---

# Building a feature in the sandbox

## Before you start

Read `apps/experiment/AGENTS.md`. The constraint that matters: this app connects
as `experiment_user` and cannot write. Design around that rather than fighting it.

## Steps

1. **Confirm the data you need is readable.** `experiment_user` has `SELECT` on
   `projects (id, name, description, created_at, updated_at)` and nothing else.
   Not `internal_cost`. Not `project_secrets`. If your feature needs a column
   nobody has granted, that is a conversation with whoever owns the schema, not
   something to work around.

2. **Put the component in `apps/experiment/components/`.** One file, one
   responsibility. Import only from `@repo/ui` and `@repo/types` — anything
   app-local becomes re-work at promotion time.

3. **Write the test first, in `tests/`.** Keeping tests at the repo root means
   they travel with the component when it moves to `packages/ui`.

4. **If the feature needs a write, stop and split it.** Build the read half
   here. Write down what the write half needs — table, columns, the shape of the
   action. Core implements it during promotion. Do not add a write path here
   "to be replaced later"; it cannot run, and it will mislead the next reader.

5. **Check denials correctly.** A blocked `UPDATE` may return zero rows rather
   than throwing. Use `classifyDenial(message, rowsAffected)` from `@repo/db`.

6. **Verify.** `pnpm db:start && pnpm test`, then `pnpm dev` and look at
   `http://localhost:3000/experiment`.

## Done means

- The component renders with real data at `/experiment`.
- Its test passes.
- It imports nothing that `packages/ui` could not import.
```

`.claude/skills/promote-to-core/SKILL.md`:

```markdown
---
name: promote-to-core
description: Use when a feature built in apps/experiment is ready to move into the high-trust core app. Moves the component into the shared package, adds any privileged write path, and records the measured diff.
---

# Promoting a feature to core

The claim this pattern makes is that promotion is refinement, not
reconstruction. Each promotion either supports that claim or falsifies it, so
measure it honestly.

## Steps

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
```

- [ ] **Step 8: Run the test**

Run: `npx vitest run tests/agent-context.test.ts`
Expected: PASS — 6 tests

- [ ] **Step 9: Commit**

```bash
git add AGENTS.md CLAUDE.md apps/core/AGENTS.md apps/experiment/AGENTS.md .claude/ tests/agent-context.test.ts
git commit -m "docs: agent context for Claude Code, Codex, and other coding agents

AGENTS.md is the portable file; CLAUDE.md defers to it so the two cannot drift.
Both state explicitly that instruction files are not the security boundary —
an agent can ignore them entirely and Postgres still refuses the write."
```

---

## Task 14: README

**Files:**
- Create: `README.md`, `docker-compose.yml`
- Test: `tests/readme.test.ts`

**Interfaces:**
- Consumes: the finished repo, and the real numbers from `docs/PROMOTION.md`.
- Produces: no code.

- [ ] **Step 1: Write the failing test**

`tests/readme.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const readme = readFileSync(resolve(__dirname, '..', 'README.md'), 'utf8')

describe('README', () => {
  it('covers every required section', () => {
    for (const heading of [
      'What this is', 'Prerequisites', 'Install and run', 'Verifying the boundary',
      'How the boundary works', 'Why not middleware', 'Adapting this to your stack',
      'Promotion', 'Limitations',
    ]) {
      expect(readme).toContain(heading)
    }
  })

  it('covers each deployment platform', () => {
    for (const platform of ['Vercel', 'AWS', 'Google Cloud', 'Kubernetes', 'Docker Compose']) {
      expect(readme).toContain(platform)
    }
  })

  it('states that the platform mechanisms are credential delivery, not the boundary', () => {
    expect(readme).toMatch(/not the security boundary/i)
  })

  it('documents the silent UPDATE semantics', () => {
    expect(readme).toMatch(/0 rows affected|zero rows affected/i)
  })

  it('does not claim the grants defend against credential disclosure', () => {
    expect(readme).toMatch(/credential disclosure|leaked credential/i)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/readme.test.ts`
Expected: FAIL — `ENOENT` on `README.md`

- [ ] **Step 3: Write the README**

Structure and required content. Write it in full — every command must be one a reader can paste.

````markdown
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
is `GRANT` and `ROW LEVEL SECURITY` in `db/migrations/0003_roles_grants_rls.sql`.

## Prerequisites

Node >= 24, pnpm >= 11, and Docker. Nothing else — no vendor CLI, no ORM.

## Install and run

```bash
pnpm install
pnpm db:start                     # docker compose up + apply migrations and seed
cp apps/core/.env.local.example       apps/core/.env.local
cp apps/experiment/.env.local.example apps/experiment/.env.local
pnpm dev                          # core :3000, experiment :3001
```

Open `http://localhost:3000` — create, rename, delete a project. It works.

Open `http://localhost:3000/experiment` — same projects, same cards. Press any
button in the escalation panel. It does not work, and the panel shows exactly why.

## Verifying the boundary

```bash
pnpm test
```

| Suite | What it proves |
|---|---|
| `boundary` | `core_user` has full CRUD; `experiment_user` is refused on `UPDATE`, `DELETE`, `INSERT`, `DROP TABLE`, self-`GRANT`, reading `project_secrets`, and reading `internal_cost` |
| `defense-in-depth` | with a write grant deliberately restored, RLS still refuses — and vice versa |
| `isolation` | `apps/experiment` cannot resolve `@repo/db-core` |
| `promotion` | the promoted component behaves identically in both apps |

Do not take the suite's word for it. Reproduce it directly:

```bash
psql 'postgresql://experiment_user:experiment_dev_pw@127.0.0.1:54322/postgres' \
  -c "update projects set name='pwned';"
# ERROR:  permission denied for table projects
```

## How the boundary works

Three locks. Only the third is load-bearing.

**Lock 1 — package resolution.** `@repo/db-core` and `@repo/db-readonly` are
separate packages, not subpaths of one. `apps/experiment` does not declare the
former, and pnpm does not hoist, so importing it is a build failure. This is
ergonomics: a fast, obvious error. It is not security.

**Lock 2 — environment.** `CORE_DATABASE_URL` is never set in the experiment
app's environment. Separate processes, separate `.env.local`, separate deploy target.

**Lock 3 — Postgres.** Include `db/migrations/0003_roles_grants_rls.sql`
verbatim in a fenced block — the reader should not have to open another file to
see the boundary — and call out these four points beneath it:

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

**RLS blocks `UPDATE` and `DELETE` silently.** With no permissive policy the rows
are invisible to modify, so the statement succeeds against nothing: **0 rows
affected, no error raised**. Only `INSERT` raises, through `WITH CHECK`. Grants,
by contrast, raise for every verb.

This matters. A boundary built on RLS alone gives you a silent no-op, not an
error — and code that checks only for a thrown exception will report it as
success. That is why this repo uses grants as the primary layer and RLS as the
backstop, rather than the other way round.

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

None of the platform mechanisms above are the security boundary. They are what
keeps the wrong credential from reaching the experiment unit. The distinction
matters:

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

## Promotion

Reproduce the "What moved", "What was added", and "Measured diff" sections from
`docs/PROMOTION.md` here, copying the diffstat numbers exactly as that file
records them. Then link `.claude/skills/promote-to-core/SKILL.md` for the
procedure to follow on the next promotion.

## Working on this with AI agents

`AGENTS.md` (portable, read by Codex/Cursor/Copilot) and `CLAUDE.md` (defers to
it) describe the two tiers. Each app has its own scoped `AGENTS.md`. Two skills
live in `.claude/skills/`.

These files are not enforcement either. An agent that ignores them writes code
that fails against Postgres. That is the property that makes the sandbox usable
for AI-assisted building: correctness does not depend on the agent's compliance.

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
````

- [ ] **Step 4: Confirm `docker-compose.yml` is documented (it already exists — Task 15 shipped it)**

Do NOT create a new compose file. Task 15 already added one for the database. This step
is only to confirm the README describes it accurately: the image tag, the port, the named
volume, and that `db:start` waits for the healthcheck before applying migrations.

<details><summary>superseded original step</summary>


</details>

Task 15 deliberately does NOT use `/docker-entrypoint-initdb.d` — it runs only on the
first boot of an empty volume and does not recurse into subdirectories, which would make
`db:reset` mean "destroy the container". Migrations apply via `psql` from
`scripts/db-apply.sh` instead. Document that reasoning; it is the kind of detail a reader
adapting this to their own stack will otherwise rediscover the hard way.

- [ ] **Step 5: Run the test and the full suite**

Run: `npx vitest run tests/readme.test.ts && pnpm test`
Expected: PASS — all suites green.

- [ ] **Step 6: Verify every README command from a clean state**

```bash
pnpm db:stop && docker system prune -f
pnpm install && pnpm db:start && pnpm db:reset && pnpm test
```

Expected: a reader following the README from scratch reaches a passing suite.
Fix the README, not the reader, if any step fails.

- [ ] **Step 7: Commit**

```bash
git add README.md docker-compose.yml tests/readme.test.ts
git commit -m "docs: README with install, verification, and platform adaptation

Covers Vercel, AWS, GCP, Kubernetes, and Docker Compose, each naming the
enforcement primitive that keeps the core credential out of the experiment
deploy unit — and states plainly that those are credential-delivery controls,
not the security boundary."
```

---

## Task 15: Replace Supabase CLI with Docker Compose (executed after Task 11, before Task 12)

**Why this exists:** the spec always required migrations portable to any Postgres 15+, and that held — there is not one Supabase construct in any migration, package, or app. Supabase appeared only as three npm scripts running a container. Removing it makes the repo's portability claim literal rather than aspirational, and removes a vendor dependency from a pattern whose whole argument is that the boundary is plain Postgres.

**Explicitly NOT adding Prisma.** It would wrap Postgres errors in `PrismaClientKnownRequestError`, and the escalation panel exists to display the raw `42501` and `permission denied for table projects`. Its `findMany()` also selects every scalar field, which hits `internal_cost` and fails the column-scoped grant. And `prisma migrate` wants a shadow database with CREATE privileges that `0003` deliberately revokes. Raw SQL plus `postgres.js` stays.

**Files:**
- Create: `docker-compose.yml`, `scripts/db-apply.sh`, `scripts/db-reset.sh`, `db/migrations/{0001,0002,0003}` (moved), `db/seed.sql` (moved)
- Delete: `supabase/` entirely
- Modify: root `package.json` scripts, `db/migrations/0003_roles_grants_rls.sql` (comment only)
- Test: `tests/database-setup.test.ts`

**Interfaces:**
- Consumes: the existing plain-SQL migrations, unchanged in content.
- Produces: `pnpm db:start`, `pnpm db:stop`, `pnpm db:reset`, `pnpm db:apply` — same contract every later task already relies on. Postgres stays on **54322** (not 5432) so the repo does not collide with a system Postgres.

**A design improvement, not just a swap.** Do NOT use `/docker-entrypoint-initdb.d`. It runs only on first boot of an empty volume, does not recurse into subdirectories, and would make `db:reset` require destroying the container. Apply migrations with an explicit `psql` script instead. That is also what a real deployment does — it exercises the same forward-application path the `DO $$ ... IF NOT EXISTS $$` guards in `0003` exist for, so those guards become load-bearing on every reset rather than decorative.

- [ ] **Step 1: Write the failing test**

`tests/database-setup.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(__dirname, '..')
const read = (p: string) => readFileSync(resolve(root, p), 'utf8')

describe('database tooling is vendor-neutral', () => {
  it('ships a docker-compose file and no supabase directory', () => {
    expect(existsSync(resolve(root, 'docker-compose.yml'))).toBe(true)
    expect(existsSync(resolve(root, 'supabase'))).toBe(false)
  })

  it('keeps migrations as plain SQL under db/migrations', () => {
    for (const f of ['0001_projects.sql', '0002_project_secrets.sql', '0003_roles_grants_rls.sql']) {
      expect(existsSync(resolve(root, 'db/migrations', f))).toBe(true)
    }
    expect(existsSync(resolve(root, 'db/seed.sql'))).toBe(true)
  })

  it('has no Supabase reference left in scripts, compose, or SQL', () => {
    const pkg = read('package.json')
    expect(pkg).not.toMatch(/supabase/i)
    expect(read('docker-compose.yml')).not.toMatch(/supabase/i)
    for (const f of ['db/migrations/0003_roles_grants_rls.sql', 'db/seed.sql']) {
      expect(read(f)).not.toMatch(/supabase/i)
    }
  })

  it('pins Postgres to a major version rather than latest', () => {
    expect(read('docker-compose.yml')).toMatch(/image:\s*postgres:\d+/)
  })

  it('exposes the same db script contract later tasks rely on', () => {
    const scripts = JSON.parse(read('package.json')).scripts
    for (const s of ['db:start', 'db:stop', 'db:reset', 'db:apply']) {
      expect(scripts).toHaveProperty(s)
    }
  })

  it('does not use docker-entrypoint-initdb.d, which only runs on first boot', () => {
    expect(read('docker-compose.yml')).not.toMatch(/docker-entrypoint-initdb\.d/)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/database-setup.test.ts`
Expected: FAIL — `docker-compose.yml` does not exist; `supabase/` does.

- [ ] **Step 3: Move the SQL, delete Supabase**

```bash
mkdir -p db
git mv supabase/migrations db/migrations
git mv supabase/seed.sql db/seed.sql
git rm -r --cached supabase >/dev/null 2>&1 || true
rm -rf supabase
```

In `db/migrations/0003_roles_grants_rls.sql`, the header comment references `supabase db reset` / `supabase db push`. Rewrite that paragraph to describe the mechanism generically, preserving the reasoning exactly:

```sql
-- Roles are cluster-scoped: `pnpm db:reset` drops and recreates the
-- `public` schema but leaves roles standing, and applying these
-- migrations forward against any already-provisioned cluster finds them
-- already present. Either way an unguarded CREATE ROLE would abort with
-- `role "core_user" already exists`, so every create sits inside a
-- DO $$ ... IF NOT EXISTS $$ block.
```

- [ ] **Step 4: Confirm `docker-compose.yml` is documented (it already exists — Task 15 shipped it)**

Do NOT create a new compose file. Task 15 already added one for the database. This step
is only to confirm the README describes it accurately: the image tag, the port, the named
volume, and that `db:start` waits for the healthcheck before applying migrations.

<details><summary>superseded original step</summary>

```yaml
# Plain Postgres. No vendor tooling — the whole point of this repo is that
# the boundary is enforced by Postgres itself, so the database it runs on
# should be the stock image.
services:
  db:
    image: postgres:17-alpine
    container_name: permissioned-sandbox-db
    environment:
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: postgres
      POSTGRES_DB: postgres
    # 54322, not 5432, so this does not collide with a system Postgres.
    ports:
      - "54322:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres -d postgres"]
      interval: 2s
      timeout: 3s
      retries: 30
    restart: unless-stopped

volumes:
  pgdata:
```

Migrations are deliberately NOT mounted into `/docker-entrypoint-initdb.d`: that path runs only on the first boot of an empty volume, which would make `db:reset` mean "destroy the container".

- [ ] **Step 5: Write the apply and reset scripts**

`scripts/db-apply.sh`:

```bash
#!/usr/bin/env bash
# Apply every migration in order, then the seed. Idempotent by design:
# this is the same forward-application path a real deployment uses, which
# is why 0003 guards its CREATE ROLE statements.
set -euo pipefail

DB_URL="${SUPERUSER_DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

for f in "$ROOT"/db/migrations/*.sql; do
  echo "applying $(basename "$f")"
  psql "$DB_URL" -v ON_ERROR_STOP=1 -q -f "$f"
done

if [ -f "$ROOT/db/seed.sql" ]; then
  echo "applying seed.sql"
  psql "$DB_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/db/seed.sql"
fi

echo "database ready"
```

`scripts/db-reset.sh`:

```bash
#!/usr/bin/env bash
# Drop the public schema and re-apply. Roles are cluster-scoped and
# deliberately survive this, so every reset re-runs the CREATE ROLE guards
# in 0003 against roles that already exist — the exact case they exist for.
set -euo pipefail

DB_URL="${SUPERUSER_DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

psql "$DB_URL" -v ON_ERROR_STOP=1 -q -c 'drop schema if exists public cascade; create schema public;'
exec "$ROOT/scripts/db-apply.sh"
```

`chmod +x` both.

- [ ] **Step 6: Rewrite the npm scripts**

In root `package.json`, replace the three Supabase scripts with:

```json
    "db:start": "docker compose up -d --wait && pnpm db:apply",
    "db:stop": "docker compose down",
    "db:apply": "bash scripts/db-apply.sh",
    "db:reset": "bash scripts/db-reset.sh",
    "db:nuke": "docker compose down -v",
```

`--wait` blocks until the healthcheck passes, so `db:apply` never races the server. `db:nuke` is the escape hatch that also destroys the volume.

- [ ] **Step 7: Verify from a genuinely clean state**

This is the real test of the task. Run in order and paste the real output of each:

```bash
pnpm db:nuke          # destroy any existing volume
pnpm db:start         # up, wait for healthy, apply migrations + seed
pnpm test             # full suite
```

Expected: `pnpm test` → **67/67 passing** (61 from Task 11, plus 6 new). If the count differs, report the real number.

Then prove reset works and that the role guards hold on a second application:

```bash
pnpm db:reset
pnpm db:reset         # twice — the second proves the CREATE ROLE guards work
pnpm test
```

Both resets must succeed. A failure on the second reset with `role "core_user" already exists` means the guards are broken.

- [ ] **Step 8: Re-verify the boundary itself, by hand**

The database was rebuilt by new tooling, so re-prove the thing the repo exists to demonstrate. Paste real output:

```bash
psql 'postgresql://experiment_user:experiment_dev_pw@127.0.0.1:54322/postgres' -c "update projects set name='pwned';"
psql 'postgresql://experiment_user:experiment_dev_pw@127.0.0.1:54322/postgres' -c "select * from projects limit 1;"
psql 'postgresql://experiment_user:experiment_dev_pw@127.0.0.1:54322/postgres' -c "select name from projects limit 1;"
```

Expected: `permission denied for table projects`, `permission denied for table projects`, then a real row. If any differs, STOP and report BLOCKED.

- [ ] **Step 9: Commit**

```bash
git add docker-compose.yml scripts/ db/ package.json pnpm-lock.yaml tests/database-setup.test.ts
git add -u supabase 2>/dev/null || true
git commit -m "refactor: replace the Supabase CLI with plain Postgres in Docker Compose

The migrations were always vendor-neutral SQL and the data layer was always
postgres.js; Supabase only ever ran the container. Migrations now apply via
psql from an explicit script rather than docker-entrypoint-initdb.d, which
runs only on first boot — so db:reset re-applies them against a live cluster,
the same forward path a real deployment uses."
```

---

## Task 16: An installable, store-agnostic skill for adopting the pattern

**Why:** the repo already ships two skills scoped to ITSELF. This is a third, different artifact: one a reader installs into their own agent setup to apply the pattern to **their** stack. It is the transferable output of the whole project.

**The framing that matters.** This repo implements the pattern with Next.js and Postgres, but neither is load-bearing. The invariant is:

> Two deploy units, two credentials, and no path by which the low-trust unit obtains the high-trust one — with the read-only restriction enforced by the **data layer**, not by application code.

Postgres `GRANT` + RLS is one way to satisfy that. So are MySQL column grants, SQL Server row-level security, MongoDB read-only roles, DynamoDB IAM fine-grained access, BigQuery/Snowflake column policies, and a scoped read-only API token when the sandbox has no direct data access at all. The skill must lead with the invariant and treat every engine as an implementation of it.

**The most valuable thing the skill can do is tell a reader when the pattern does NOT apply to them.** If a store cannot express a credential that is structurally unable to write, this pattern cannot be built on it — and middleware is not a substitute, because the sandbox can import the client directly and bypass it. Saying so plainly is worth more than a recipe that quietly degrades into a convention.

**Files:**
- Create: `skill/permissioned-sandbox/SKILL.md`, `skill/permissioned-sandbox/references/{choosing-your-enforcement-point.md,recipes-sql.md,recipes-nosql-and-api.md,gotchas.md,deploy-separation.md}`, `skill/README.md`
- Test: `tests/skill.test.ts` (in `example/tests/` if Task 17 has landed)

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const repoRoot = resolve(__dirname, '..', '..')   // adjust if run before Task 17
const read = (p: string) => readFileSync(resolve(repoRoot, p), 'utf8')
const DIR = 'skill/permissioned-sandbox'

describe('installable skill', () => {
  it('has valid frontmatter', () => {
    const doc = read(`${DIR}/SKILL.md`)
    expect(doc.startsWith('---')).toBe(true)
    expect(doc).toMatch(/^name: permissioned-sandbox$/m)
    expect(doc).toMatch(/^description: .{40,}$/m)
  })

  it('ships every reference file it cites', () => {
    for (const f of ['choosing-your-enforcement-point.md', 'recipes-sql.md',
                     'recipes-nosql-and-api.md', 'gotchas.md', 'deploy-separation.md']) {
      expect(existsSync(resolve(repoRoot, DIR, 'references', f))).toBe(true)
    }
  })

  it('leads with a store-agnostic invariant, not with Postgres', () => {
    const doc = read(`${DIR}/SKILL.md`)
    const firstThird = doc.slice(0, Math.floor(doc.length / 3))
    expect(firstThird).toMatch(/two (deploy units|credentials)/i)
    // Postgres may appear later as one implementation, but must not be the premise.
    expect(firstThird).not.toMatch(/^#+ .*postgres/im)
  })

  it('covers engines beyond Postgres', () => {
    const sql = read(`${DIR}/references/recipes-sql.md`)
    const other = read(`${DIR}/references/recipes-nosql-and-api.md`)
    for (const engine of [/mysql|mariadb/i, /sql server|mssql/i]) expect(sql).toMatch(engine)
    for (const engine of [/mongo/i, /dynamo/i]) expect(other).toMatch(engine)
  })

  it('tells the reader when the pattern does NOT apply', () => {
    const doc = read(`${DIR}/SKILL.md`) + read(`${DIR}/references/choosing-your-enforcement-point.md`)
    expect(doc).toMatch(/does not apply|cannot be|not a fit|do not use this/i)
  })

  it('rejects middleware as a substitute for data-layer enforcement', () => {
    const all = read(`${DIR}/SKILL.md`) + read(`${DIR}/references/choosing-your-enforcement-point.md`)
    expect(all).toMatch(/middleware/i)
  })

  it('states the credential-disclosure limit and that instruction files do not enforce', () => {
    const doc = read(`${DIR}/SKILL.md`)
    expect(doc).toMatch(/credential disclosure|leaked credential/i)
    expect(doc).toMatch(/not (the )?(a )?security boundary/i)
  })

  it('never makes an application role the table owner in any SQL sample', () => {
    const sql = read(`${DIR}/references/recipes-sql.md`)
    expect(sql).not.toMatch(/owner to (core_user|app_user|write_user)/i)
  })

  it('is self-contained — no path that only resolves inside this repo', () => {
    const doc = read(`${DIR}/SKILL.md`)
    expect(doc).not.toMatch(/apps\/experiment\/components/)
    expect(doc).not.toMatch(/\/Users\//)
  })
})
```

- [ ] **Step 2: Run it, watch it fail** (`ENOENT` on SKILL.md).

- [ ] **Step 3: `SKILL.md`** — the store-agnostic spine.

```markdown
---
name: permissioned-sandbox
description: Use when adding a low-trust experiment or sandbox tier to an existing application so prototype or AI-generated code can read real data but is architecturally unable to write it. Enforcement lives in the data layer — database grants, IAM policy, or a scoped token — never in application code.
---
```

Body, in this order:

1. **The invariant**, stated before any technology: two deploy units, two credentials, no path from the low-trust unit to the high-trust credential, and the restriction enforced by the data layer. Everything else in the skill is an implementation of this sentence.
2. **Decide whether the pattern applies at all** → point at `references/choosing-your-enforcement-point.md`. This comes BEFORE any recipe. Include the disqualifying cases inline: the sandbox needs to write; the store cannot express a read-only credential; the threat model includes someone with deploy-secret access.
3. **Why middleware is not the alternative.** The sandbox can import the data client directly, and then the middleware never runs. It cannot survive its own threat model. Middleware is a reasonable second layer over a data-layer boundary; it is not a substitute for one.
4. **The steps**, engine-neutral: inventory exactly what the sandbox must READ (name fields, not whole tables); create the restricted credential using the recipe for your store; make the privileged client unresolvable from the sandbox's build; give the sandbox its own deploy unit and only its own credential; verify by attempting writes and reading the errors.
5. **The verification checklist** — the reader must attempt each and see it refused: create, update, delete, schema change, privilege change, reading an ungranted field, reading an ungranted collection/table. Note that the *error text* varies by engine and some engines fail silently; `references/gotchas.md` covers that.
6. **Pointers** to each reference file with one line on what it answers.
7. **The honest limits**: defends against application-layer mistakes, not credential disclosure; agent instruction files are ergonomics, not enforcement; a sandbox feature that needs to write needs a different design.

Write it as instructions to an agent working in an unfamiliar repo. No paths from this repository.

- [ ] **Step 4: `references/choosing-your-enforcement-point.md`**

A decision procedure, not a lecture. Walk the reader through: where does the sandbox get data — direct database connection, a shared API, or an ORM against the same database? For each, name the enforcement point. Then a capability table: for each store, can it express (a) a read-only credential, (b) field/column-level restriction, (c) row-level restriction. Cover Postgres, MySQL/MariaDB, SQL Server, Oracle, SQLite, MongoDB, DynamoDB, Firestore, BigQuery, Snowflake, and "no direct access — API only".

Then the honest exits: SQLite has no meaningful in-process credential separation, so use file permissions and a separate process, or accept that the pattern does not apply. If the sandbox reaches data only through your own API, the boundary must live in that API's token scopes — and if your API cannot issue a read-only scope, that is the work to do first.

- [ ] **Step 5: `references/recipes-sql.md`**

Working, parameterised snippets per engine, each preserving the reasoning in comments.
- **Postgres** — the full treatment: a NOLOGIN owner role (never an app role — owners bypass RLS and can re-grant to themselves), `DO $$ ... IF NOT EXISTS $$` role guards, column-scoped `SELECT`, `ENABLE` + `FORCE` row level security, no write policy for the sandbox role, `drop policy if exists` before `create policy` (Postgres has no `CREATE POLICY IF NOT EXISTS`), and a `statement_timeout` role attribute if the sandbox exposes arbitrary SQL.
- **MySQL / MariaDB** — column-level `GRANT SELECT (cols)`, a separate user per app, `REVOKE` defaults. Note plainly: **no row-level security**; row restriction needs a view plus `DEFINER` semantics, and views are only as good as the grants beneath them.
- **SQL Server** — `GRANT SELECT ON ... (columns)`, `DENY` beating `GRANT`, and native Row-Level Security via `CREATE SECURITY POLICY` with a filter predicate.
- **Oracle** — a read-only user plus VPD / fine-grained access control, briefly.
Say which of these support column-level and row-level restriction natively, since that determines how much of the pattern survives.

- [ ] **Step 6: `references/recipes-nosql-and-api.md`**

- **MongoDB** — a custom role with only the `find` action on named collections; field-level exclusion via a read-only view (`db.createView`) or `$project`; a separate connection string per app. Note that field-level restriction is weaker than a column grant: a view is enforced server-side but must be the only thing granted.
- **DynamoDB** — IAM is the enforcement point and is genuinely strong here: an identity-based policy allowing only `dynamodb:GetItem`/`Query` on a table ARN, narrowed with `dynamodb:Attributes` condition keys and `dynamodb:Select` to prevent full-item reads. Include a policy skeleton.
- **Firestore** — security rules, with the caveat that rules govern client SDK access, not admin SDK access, so the sandbox must not hold admin credentials.
- **BigQuery / Snowflake** — column-level security and row access policies; note these are mature and a good fit.
- **API-only** — when the sandbox has no direct data access, the boundary is a token scope. A read-only OAuth scope or a separate API key with read-only permission, issued to the sandbox deploy unit and never to a human's local `.env`. Include the check: can a holder of that token perform a write via any endpoint? If yes, the scope is not the boundary.

- [ ] **Step 7: `references/gotchas.md`**

Universal first, then engine-specific.
- **Universal**: a denial that returns zero rows instead of an error is indistinguishable from "no matching data" — check affected-row counts, not just exceptions. Default-deny beats enumerated-deny: grant what is needed rather than revoking what is not. A `SELECT *` against a field-restricted credential usually fails, so name fields explicitly.
- **Postgres, verified in this project's own implementation**: both enforcement layers raise SQLSTATE `42501` and are distinguishable only by message (`permission denied for table X` vs `new row violates row-level security policy`); DDL raises `must be owner of table X`, which is a third message with the same code. RLS refuses UPDATE and DELETE **silently** — zero rows, no exception — while only INSERT raises via `WITH CHECK`. State the consequence: code that checks only for a thrown error reports a blocked write as success, which is why grants belong as the primary layer and RLS as the backstop.
- **Migration idempotency** if migrations may be applied forward against a live cluster: `create table if not exists`, guarded seeds, drop/create policy pairs.

- [ ] **Step 8: `references/deploy-separation.md`**

The invariant restated per platform, naming the actual enforcement primitive: Vercel (per-project env vars; a preview deployment inherits its project's, so the sandbox must be its own project), AWS (IAM resource policy on the secret; prefer RDS IAM auth over a static password), Google Cloud (`roles/secretmanager.secretAccessor` bound per-secret, never project-wide — the common misconfiguration), Kubernetes (separate namespaces with RBAC; NetworkPolicy is NOT the boundary here), and plain Docker Compose. Include the pooling note: safe when each app holds its own credential and never switches roles per request; a shared pool with per-request role switching needs session-mode pooling or separate pools. Close with the section stating these are credential-DELIVERY controls, not a second security layer.

- [ ] **Step 9: `skill/README.md`**

What it is, how to install (copy `permissioned-sandbox/` into `~/.claude/skills/` globally or `.claude/skills/` per-project), that the content is plain Markdown any agent can read, and that this repo's own `.claude/skills/` holds two different repo-scoped skills. One line noting the worked reference implementation lives in `example/` and uses Postgres, but the skill is not limited to it.

- [ ] **Step 10: Verify**

Run the skill test → 9 passing. Full suite → report exact counts.
Then read `SKILL.md` as if you had never seen this repo, and confirm someone on MySQL or DynamoDB could follow it without feeling it was written for someone else.
Spot-check the SQL and the IAM policy skeletons for syntax errors — an engine you cannot test is no excuse for a snippet that does not parse. Say in your report which snippets you were able to verify and which you could not.

- [ ] **Step 11: Commit**

```bash
git add skill/ tests/skill.test.ts   # path depends on whether Task 17 has landed
git commit -m "feat: installable, store-agnostic skill for the permissioned sandbox pattern

Leads with the invariant — two deploy units, two credentials, enforcement in
the data layer — and treats Postgres as one implementation among several.
Covers MySQL, SQL Server, MongoDB, DynamoDB, BigQuery/Snowflake, and the
API-token case, plus how to tell when the pattern does not apply at all."
```


---

## Task 17: Restructure for publication — app under `example/`, docs at root

**Why:** this repo is published as the companion to an argument. A reader landing on it should meet the explanation first and the implementation second. Right now the root is a working monorepo with the docs tucked inside it; that inverts the emphasis. After this task the root reads as a document with a worked example attached.

**Target layout:**

```
/
├── README.md              the pattern, for a reader deciding whether to adopt it
├── AGENTS.md              how an agent should work in this repo
├── CLAUDE.md              defers to AGENTS.md
├── .claude/skills/        repo-scoped skills (experiment-feature, promote-to-core)
├── docs/
│   ├── PROMOTION.md
│   ├── POST-2-PROMPT.md
│   └── superpowers/{specs,plans}
└── example/               the working implementation
    ├── apps/{core,experiment}
    ├── packages/{ui,types,db,db-core,db-readonly}
    ├── db/{migrations,seed.sql}
    ├── scripts/
    ├── tests/
    ├── docker-compose.yml
    ├── package.json, pnpm-workspace.yaml, pnpm-lock.yaml
    ├── turbo.json, tsconfig.base.json, vitest.config.ts
    └── .npmrc
```

**Decision — no root `package.json`.** Adding one risks pnpm treating the root as a second workspace root, and it hides which directory is the project. The README documents `cd example` instead. Unambiguous beats convenient here.

**Files:**
- Move: everything listed under `example/` above, via `git mv` so history follows
- Modify: `README.md` (paths and commands), `AGENTS.md`, `apps/*/AGENTS.md` if they cite paths, the seven tests that resolve root-relative paths, and both `.claude/skills/*/SKILL.md`
- Test: `tests/layout.test.ts` (new, lives at `example/tests/`)

- [ ] **Step 1: Write the failing test**

`example/tests/layout.test.ts` — note `repoRoot` is one level above the workspace root now:

```ts
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const workspace = resolve(__dirname, '..')          // example/
const repoRoot = resolve(workspace, '..')           // repository root

describe('published layout', () => {
  it('keeps the explanation at the repository root', () => {
    for (const f of ['README.md', 'AGENTS.md', 'CLAUDE.md', 'docs/PROMOTION.md']) {
      expect(existsSync(resolve(repoRoot, f))).toBe(true)
    }
  })

  it('keeps the implementation under example/', () => {
    for (const f of ['package.json', 'docker-compose.yml', 'apps/core', 'apps/experiment',
                     'packages/ui', 'db/migrations', 'scripts/db-apply.sh']) {
      expect(existsSync(resolve(workspace, f))).toBe(true)
    }
  })

  it('does not leave a second workspace root at the top level', () => {
    expect(existsSync(resolve(repoRoot, 'package.json'))).toBe(false)
    expect(existsSync(resolve(repoRoot, 'pnpm-workspace.yaml'))).toBe(false)
  })

  it('tells the reader where the example lives and how to run it', () => {
    const readme = readFileSync(resolve(repoRoot, 'README.md'), 'utf8')
    expect(readme).toMatch(/cd example/)
  })
})
```

- [ ] **Step 2: Run it and watch it fail**

Run from the repo root: `npx vitest run tests/layout.test.ts --root .`
Expected: FAIL — `example/` does not exist yet.

- [ ] **Step 3: Move the tree**

```bash
mkdir -p example
for p in apps packages db scripts tests docker-compose.yml package.json \
         pnpm-workspace.yaml pnpm-lock.yaml turbo.json tsconfig.base.json \
         vitest.config.ts .npmrc; do
  git mv "$p" "example/$p"
done
```

`.gitignore` stays at the root — its patterns (`node_modules/`, `.next/`, `.env*`) are unanchored and still match at any depth. Verify that assumption rather than trusting it: after moving, run `git status --short` and confirm no `node_modules` or `.next` path appears as untracked.

Delete the old root `node_modules` if it lingers, then reinstall inside `example/`.

- [ ] **Step 4: Fix the tests that resolve root-relative paths**

Seven files use `resolve(__dirname, '..')` as `root`. That constant now points at `example/`, which is correct for most of them. Three need a second constant for files that live above:

- `tests/readme.test.ts` — `README.md` is now at `resolve(root, '..', 'README.md')`
- `tests/agent-context.test.ts` — root `AGENTS.md` and `CLAUDE.md` are at `resolve(root, '..')`; the app-scoped `apps/*/AGENTS.md` files stay relative to `root`; `.claude/skills/**` is at `resolve(root, '..', '.claude/skills')`
- `tests/isolation.test.ts` — its grep runs with `cwd: root`, which is still correct since `apps/experiment` moved with it. Confirm rather than assume.

Introduce a named constant (`repoRoot`) rather than scattering `'..'` through the assertions, so a future move needs one edit.

- [ ] **Step 5: Update every path reference in prose**

Search all Markdown for paths that changed and fix each: `README.md`, `AGENTS.md`, `apps/core/AGENTS.md`, `apps/experiment/AGENTS.md`, both `.claude/skills/*/SKILL.md`, and `docs/PROMOTION.md`.

The README's install block becomes:

```bash
git clone <repo> && cd <repo>/example
pnpm install
pnpm db:start
pnpm dev
```

Every `pnpm` command in the README must be introduced as running from `example/`. A reader who copies a command from the middle of the document and runs it at the root should not be silently confused — state the working directory once, prominently, near the top of the install section.

Paths to migrations become `example/db/migrations/...` when cited from a root-level document, and stay `db/migrations/...` inside files that live in `example/`. Get this right per-file rather than with a blanket find-and-replace.

- [ ] **Step 6: Verify**

```bash
cd example
pnpm install
pnpm db:reset
pnpm test          # expect 86/86 — 82 existing plus 4 new layout tests
pnpm typecheck
```

Then confirm both apps still run from the new location: `pnpm dev`, load `http://localhost:3000` and `http://localhost:3000/experiment`, confirm the sandbox renders styled and that clicking Rename still returns the Postgres denial. Stop the servers.

Then re-verify the boundary, since the migration path moved:

```bash
psql 'postgresql://experiment_user:experiment_dev_pw@127.0.0.1:54322/postgres' -c "update projects set name='pwned';"
```
Expected: `ERROR:  permission denied for table projects`

- [ ] **Step 7: Commit**

```bash
git add -A example .gitignore README.md AGENTS.md CLAUDE.md docs .claude
git commit -m "refactor: move the implementation under example/, docs to the root

The repository is published as the companion to a written argument, so the
root should read as the explanation with a worked example attached rather
than as a monorepo with documentation inside it."
```

`git add -A` is acceptable HERE and only here, because a rename-heavy move needs git to see deletions and additions together for rename detection to work. Verify with `git status` first that nothing unintended is staged.

---

## Final verification

- [ ] `pnpm install && pnpm db:start && pnpm db:reset && pnpm test` — every suite green from a clean checkout
- [ ] `pnpm typecheck` — passes. Load-bearing, not routine: the `@ts-expect-error` guard keeping
      `internalCost` off the shared `Project` type only fires under `tsc`. `pnpm test` alone
      does not catch a regression there, because Vitest transpiles TypeScript without
      type-checking it.
- [ ] `pnpm build` — both apps build
- [ ] `pnpm dev` — `/` supports full CRUD; `/experiment` renders and every escalation is refused
- [ ] `docs/PROMOTION.md` contains a measured diffstat, not an estimate
- [ ] Adding `import { coreDb } from '@repo/db-core'` to `apps/experiment` fails the build
- [ ] `psql` as `experiment_user` cannot update `projects`
