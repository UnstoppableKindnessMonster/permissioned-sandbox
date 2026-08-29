-- No grant is ever issued on this table to experiment_user.
-- It exists to prove the default for an overlooked table is denial, not exposure.
create table if not exists public.project_secrets (
  project_id uuid primary key references public.projects(id) on delete cascade,
  api_key    text not null
);
