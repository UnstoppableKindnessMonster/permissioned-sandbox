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

-- The sandbox exposes a raw-SQL box on purpose, so bound what a hostile
-- statement can cost. Expressed as a role attribute rather than app code,
-- for the same reason everything else here is: the limit travels with the
-- credential, not with whoever remembered to check.
alter role experiment_user set statement_timeout = '5s';
alter role experiment_user set idle_in_transaction_session_timeout = '10s';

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

-- Postgres has no CREATE POLICY IF NOT EXISTS, so each policy is dropped
-- first. Re-applying this migration against a live cluster must not leave
-- a stale policy behind or fail with "policy already exists".
drop policy if exists core_all on public.projects;
create policy core_all on public.projects
  for all to core_user using (true) with check (true);

drop policy if exists exp_read on public.projects;
create policy exp_read on public.projects
  for select to experiment_user using (true);
-- Deliberately no insert/update/delete policy for experiment_user.

alter table public.project_secrets enable row level security;
alter table public.project_secrets force  row level security;

drop policy if exists secrets_core_all on public.project_secrets;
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
