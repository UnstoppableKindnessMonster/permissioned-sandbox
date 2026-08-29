insert into public.projects (name, description, internal_cost) values
  ('Atlas',    'Core billing rewrite.',            125000.00),
  ('Beacon',   'Customer-facing status page.',      18000.00),
  ('Corvus',   'Internal analytics pipeline.',      64000.00);

insert into public.project_secrets (project_id, api_key)
select id, 'sk_live_' || replace(id::text, '-', '') from public.projects;
