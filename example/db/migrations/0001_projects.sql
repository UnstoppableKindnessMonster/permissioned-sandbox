create extension if not exists "pgcrypto";

create table if not exists public.projects (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  description   text not null default '',
  -- internal_cost is deliberately excluded from the sandbox's column grants.
  internal_cost numeric(12,2) not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
