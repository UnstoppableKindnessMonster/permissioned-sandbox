insert into public.projects (name, description, internal_cost)
select v.name, v.description, v.internal_cost
from (values
  ('Atlas',  'Core billing rewrite.',        125000.00),
  ('Beacon', 'Customer-facing status page.',  18000.00),
  ('Corvus', 'Internal analytics pipeline.',  64000.00)
) as v(name, description, internal_cost)
where not exists (select 1 from public.projects);

insert into public.project_secrets (project_id, api_key)
select p.id, 'sk_live_' || replace(p.id::text, '-', '')
from public.projects p
where not exists (
  select 1 from public.project_secrets s where s.project_id = p.id
);
