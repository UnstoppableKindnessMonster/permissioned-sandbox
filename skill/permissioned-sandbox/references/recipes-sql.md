# Recipes: SQL engines

Each recipe creates two identities against one database:

- `trusted_writer` — the existing application's credential; reads and writes.
- `sandbox_reader` — the low-trust unit's credential; reads a named column list
  on named tables and can do nothing else.

Rename them to match your conventions. Replace `app` / `public` / table and
column names with yours. Passwords appear inline only to keep the snippets
runnable; in production they come from a secrets manager and never from a file
in version control.

**Native capability summary.** This determines how much of the pattern
survives on each engine:

| Engine | Column-level `SELECT` restriction | Row-level restriction |
| --- | --- | --- |
| PostgreSQL | native (column-list `GRANT`) | native (RLS policies) |
| MySQL / MariaDB | native (column-list `GRANT`) | **none** — views only |
| SQL Server | native (column `GRANT`/`DENY`) | native (`CREATE SECURITY POLICY`) |
| Oracle | not for `SELECT` — use a view or Data Redaction | native (VPD / FGAC) |

---

## PostgreSQL

The full treatment, because Postgres has every piece natively.

```sql
-- ------------------------------------------------------------------
-- Roles are cluster-scoped, so they survive a schema drop and are
-- already present when these statements are re-applied to a live
-- cluster. An unguarded CREATE ROLE aborts with "role already exists",
-- so every create sits inside a DO block with an IF NOT EXISTS guard.
-- ------------------------------------------------------------------
do $$
begin
  -- The owner NEVER logs in. A table's owner bypasses row level
  -- security and can re-grant privileges to itself, so if an
  -- application role owned the tables, both enforcement layers below
  -- would be advisory. Ownership therefore goes to a role no
  -- application connects as.
  if not exists (select from pg_roles where rolname = 'app_owner') then
    create role app_owner nologin;
  end if;

  if not exists (select from pg_roles where rolname = 'trusted_writer') then
    create role trusted_writer login password 'CHANGE_ME';
  end if;

  if not exists (select from pg_roles where rolname = 'sandbox_reader') then
    create role sandbox_reader login password 'CHANGE_ME';
  end if;
end
$$;

-- Optional but recommended if the sandbox can run arbitrary SQL: bound
-- what a hostile or accidental statement can cost. Expressed as a role
-- attribute so the limit travels with the credential rather than with
-- whoever remembered to set it.
alter role sandbox_reader set statement_timeout = '5s';
alter role sandbox_reader set idle_in_transaction_session_timeout = '10s';

-- ------------------------------------------------------------------
-- Schema access. Default-deny: revoke from PUBLIC first, then grant
-- USAGE only. Neither application role gets CREATE, so neither can add
-- a table and grant itself access to it.
-- ------------------------------------------------------------------
revoke all on schema public from public;
grant usage on schema public to trusted_writer, sandbox_reader;
grant all   on schema public to app_owner;

-- Ownership moves to the non-login role.
alter table public.projects owner to app_owner;
alter table public.secrets  owner to app_owner;

-- ------------------------------------------------------------------
-- Layer 1: GRANTS. Denies loudly, for every verb, including DDL.
-- ------------------------------------------------------------------
revoke all on public.projects from trusted_writer, sandbox_reader;
revoke all on public.secrets  from trusted_writer, sandbox_reader;

grant select, insert, update, delete on public.projects to trusted_writer;
grant select, insert, update, delete on public.secrets  to trusted_writer;

-- Column-scoped read. `internal_cost` is simply absent from the grant,
-- so it is invisible without a view — and `select *` fails, because the
-- star expands to include the ungranted column.
grant select (id, name, description, created_at, updated_at)
  on public.projects to sandbox_reader;

-- public.secrets: no grant at all. Not even select.

-- ------------------------------------------------------------------
-- Layer 2: ROW LEVEL SECURITY. Independent of the grants above, so it
-- still holds if someone later adds a write grant by mistake.
-- FORCE subjects the table owner to policy as well.
-- ------------------------------------------------------------------
alter table public.projects enable row level security;
alter table public.projects force  row level security;

-- Postgres has no CREATE POLICY IF NOT EXISTS, so drop first. Re-applying
-- must neither fail with "policy already exists" nor leave a stale one.
drop policy if exists trusted_all on public.projects;
create policy trusted_all on public.projects
  for all to trusted_writer using (true) with check (true);

drop policy if exists sandbox_read on public.projects;
create policy sandbox_read on public.projects
  for select to sandbox_reader using (true);
-- Deliberately no insert/update/delete policy for sandbox_reader.
-- Read gotchas.md before relying on this: RLS refuses UPDATE and DELETE
-- SILENTLY. The grant layer above is what makes those fail loudly.

alter table public.secrets enable row level security;
alter table public.secrets force  row level security;

drop policy if exists secrets_trusted_all on public.secrets;
create policy secrets_trusted_all on public.secrets
  for all to trusted_writer using (true) with check (true);

-- ------------------------------------------------------------------
-- Future tables default to no access for either application role,
-- whichever role creates them. This survives a later blanket
-- `grant ... on all tables`.
-- ------------------------------------------------------------------
alter default privileges for role app_owner in schema public
  revoke all on tables from trusted_writer, sandbox_reader;
```

Two Postgres-specific notes:

- Since Postgres 16, a non-superuser `CREATEROLE` grantor's implicit membership
  in a role it creates does **not** include `SET` by default. If your migration
  runs as such a role and needs to `set role app_owner`, request it explicitly:
  `grant app_owner to <migrating_role> with set true;` — granting membership in
  `app_owner` only to the migration identity, never to either application role.
- With `FORCE` row level security and no policy for `app_owner`, `app_owner`
  itself can neither read nor write. That is intended. It is only harmless
  because migrations typically run as a `BYPASSRLS` superuser; a data migration
  run under a non-`BYPASSRLS` role would silently affect zero rows.

## MySQL / MariaDB

MySQL has column-level grants but **no row-level security**. Row restriction
requires a view, and a view is only as good as the grants beneath it.

```sql
-- One user per application, host-scoped. Use '%' only if your network
-- boundary is doing that work for you.
create user if not exists 'trusted_writer'@'%' identified by 'CHANGE_ME';
create user if not exists 'sandbox_reader'@'%' identified by 'CHANGE_ME';

-- Default-deny. A freshly created MySQL user has only USAGE, but revoke
-- explicitly so re-running this is idempotent against an existing user
-- that may have accumulated privileges.
revoke all privileges, grant option from 'sandbox_reader'@'%';
revoke all privileges, grant option from 'trusted_writer'@'%';

grant select, insert, update, delete on app.projects to 'trusted_writer'@'%';
grant select, insert, update, delete on app.secrets  to 'trusted_writer'@'%';

-- Column-scoped read. `internal_cost` is not listed, so it is unreadable
-- and `select *` on the table fails for this user.
grant select (id, name, description, created_at, updated_at)
  on app.projects to 'sandbox_reader'@'%';

-- app.secrets: no grant at all.
flush privileges;
```

Row restriction, when you need it:

```sql
-- The view runs with the privileges of its DEFINER, so define it as a
-- privileged account and grant the sandbox SELECT on the VIEW ONLY.
-- If the sandbox also holds SELECT on app.projects, the view restricts
-- nothing.
create definer = 'schema_owner'@'localhost' sql security definer
  view app.projects_public as
  select id, name, description, created_at, updated_at
  from app.projects
  where deleted_at is null;

grant select on app.projects_public to 'sandbox_reader'@'%';
revoke all privileges on app.projects from 'sandbox_reader'@'%';
```

MariaDB accepts the same syntax. Neither engine gives you a policy that
survives someone granting table access later — audit the grants, do not assume
the view protects you.

## SQL Server

Column-level grants, an explicit `DENY` that beats any `GRANT`, and native
row-level security.

```sql
-- Login (server) plus user (database). Contained databases can skip the login.
-- CREATE LOGIN / CREATE USER are executed through EXEC because several
-- SQL Server and Azure SQL versions require them to be the only statement
-- in their batch, which rules out a plain IF guard.
if not exists (select 1 from sys.server_principals where name = 'sandbox_reader')
  exec('create login sandbox_reader with password = ''CHANGE_ME''');
go

if not exists (select 1 from sys.database_principals where name = 'sandbox_reader')
  exec('create user sandbox_reader for login sandbox_reader');
go

-- Column-scoped read.
grant select (id, name, description, created_at, updated_at)
  on dbo.projects to sandbox_reader;

-- DENY outranks GRANT at every level, including membership in a role that
-- was granted the privilege. Use it for anything that must never be
-- readable regardless of a later mistake.
deny select on dbo.projects(internal_cost) to sandbox_reader;
deny select, insert, update, delete on dbo.secrets to sandbox_reader;
go

-- Row-level security: an inline table-valued function is the predicate,
-- and a security policy binds it to the table as a FILTER (rows vanish
-- from reads) and/or a BLOCK (writes are rejected).
create function dbo.fn_sandbox_rows(@deleted_at datetime2)
  returns table
  with schemabinding
as
  return select 1 as allowed
    where @deleted_at is null
       or user_name() <> 'sandbox_reader';
go

create security policy dbo.sandbox_row_policy
  add filter predicate dbo.fn_sandbox_rows(deleted_at) on dbo.projects
  with (state = on);
go
```

Note that a `FILTER PREDICATE` makes rows disappear rather than raising — the
same silent-denial trap described in `gotchas.md`. `BLOCK PREDICATE` raises on
write, but the grant layer is what you rely on for the sandbox.

## Oracle

Oracle grants column privileges for `INSERT`, `UPDATE`, and `REFERENCES` but
**not for `SELECT`**, so column hiding uses a view (or Data Redaction / VPD
column masking) rather than a grant.

```sql
create user sandbox_reader identified by "CHANGE_ME";
grant create session to sandbox_reader;

-- A view is the column boundary. The sandbox gets SELECT on the view only,
-- and never on APP.PROJECTS itself.
create or replace view app.projects_public as
  select id, name, description, created_at, updated_at from app.projects;

grant select on app.projects_public to sandbox_reader;
-- No grant on app.projects, and none on app.secrets.
```

Row restriction uses Virtual Private Database: a policy function returns a
predicate string that Oracle appends to every statement of the given type.

```sql
create or replace function app.sandbox_predicate(
  schema_name in varchar2, table_name in varchar2
) return varchar2 as
begin
  if sys_context('userenv', 'session_user') = 'SANDBOX_READER' then
    return 'deleted_at is null';
  end if;
  return '1=1';
end;
/

begin
  dbms_rls.add_policy(
    object_schema   => 'APP',
    object_name     => 'PROJECTS_PUBLIC',
    policy_name     => 'SANDBOX_ROWS',
    function_schema => 'APP',
    policy_function => 'SANDBOX_PREDICATE',
    statement_types => 'SELECT'
  );
end;
/
```

VPD is an Enterprise Edition feature. If you are on Standard Edition, the view
with a `where` clause is your row restriction, and the read-only grant is still
the part that matters.
