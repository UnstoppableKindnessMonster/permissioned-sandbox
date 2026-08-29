# Gotchas

## Universal

**A denial that returns zero rows is indistinguishable from "no match."**
Several engines refuse a write by making the target rows invisible rather than
by raising: Postgres RLS on `UPDATE`/`DELETE`, SQL Server RLS filter
predicates, Oracle VPD, MongoDB views. Nothing is thrown. A test shaped like
`expect(() => update()).toThrow()` **passes when the write succeeded and fails
to notice when it was silently refused** — and worse, application code that
treats "no exception" as success will report a blocked write as done.

Assert on all three: the exception (where one is raised), the **affected-row
count**, and a **re-read** confirming the stored value is unchanged. Use a row
you know exists, so that zero-affected can only mean refusal.

**Default-deny beats enumerated-deny.** Grant the specific fields and
containers the sandbox needs; do not grant broadly and then revoke the
sensitive parts. Enumerated denies go stale the moment someone adds a column,
a table, or a collection — and nobody remembers to update the deny list. Where
your engine supports it, also set the default for future objects (Postgres
`alter default privileges`, IAM's implicit deny, MongoDB's named-collection
privileges).

**A wildcard read usually fails against a field-restricted credential, and that
is a feature.** `SELECT *` expands to every column including the ungranted one,
so it errors rather than silently omitting it. Name your fields explicitly in
the sandbox's queries — and be aware that ORMs and query builders emit `SELECT
*` by default, so this will surface as a confusing permission error on your
first query. Configure the model/entity to list only the granted columns.

**Verify with the sandbox credential, not with your own.** The single most
common false pass: running the verification suite as an admin or as the trusted
app's user, watching everything succeed, and concluding the grants work. Every
check in the SKILL.md checklist must be executed by the restricted identity.

**Connections outlive grants.** Some engines evaluate privileges at connection
or statement-preparation time. After changing grants, reconnect (and restart
your pool) before testing, or you will be testing the old privileges.

## PostgreSQL

Verified against a live Postgres instance.

**Three different failures share SQLSTATE `42501`**, distinguishable only by
message:

| Cause | Message |
| --- | --- |
| Grant layer refuses a verb | `permission denied for table X` |
| RLS refuses an `INSERT` | `new row violates row-level security policy for table "X"` |
| DDL attempted by a non-owner | `must be owner of table X` |

So do not branch on the SQLSTATE to tell "blocked by grant" from "blocked by
policy". If a test needs to know which layer fired, match the message — and
keep that match loose, because messages are localizable and change between
major versions.

**RLS refuses `UPDATE` and `DELETE` silently.** With a `SELECT`-only policy and
no `UPDATE`/`DELETE` policy, an update affects **zero rows and raises nothing**.
Only `INSERT` raises, via the `WITH CHECK` clause. The consequence is
structural, not cosmetic:

> Code that checks only for a thrown error will report a blocked update as a
> success.

This is why **grants are the primary layer and RLS is the backstop**. Grants
raise for every verb. RLS exists so the boundary survives someone adding a
write grant by mistake — it is not a substitute for withholding the grant.

**`SELECT *` fails under a column-scoped grant**, because `*` expands to
include the ungranted column. `permission denied for table projects` is what
you get, which reads like a table-level denial and sends people looking in the
wrong place.

**The table owner bypasses RLS and can re-grant to itself.** Therefore no
application role may own an application table. Ownership belongs to a `NOLOGIN`
role that nothing connects as. `FORCE ROW LEVEL SECURITY` subjects the owner to
policy too, but it does not stop the owner from dropping the policy.

**Superusers and `BYPASSRLS` roles ignore policies entirely.** Migrations
usually run as one, which is fine, but it means a policy bug is invisible to
anything you test as the migrating role.

**Managed platforms may leave residual ACL entries** (TRUNCATE, REFERENCES,
TRIGGER, MAINTAIN) held by platform-internal roles on newly created tables.
They are not a data path — those roles cannot log in and hold no `SELECT` — but
they will show up in `\dp` output and look alarming.

## MySQL / MariaDB

- **No row-level security.** Any row restriction goes through a `DEFINER` view,
  and the view protects nothing if the sandbox also holds privileges on the
  base table. Audit with `show grants for 'sandbox_reader'@'%';`.
- Privilege changes may need `flush privileges` depending on how they were
  made, and existing connections keep their old privileges.
- A column grant makes `select *` fail with
  `SELECT command denied to user ... for column '...'`.

## SQL Server

- `DENY` always beats `GRANT`, including grants inherited through role
  membership. Use it for the columns and tables that must never be readable.
- RLS `FILTER PREDICATE` hides rows silently; `BLOCK PREDICATE` raises on
  write. Do not rely on filter predicates to tell you a write was refused.
- Ownership chaining can let a view expose a base table the caller has no
  permission on — usually the behaviour you want for a column-hiding view, but
  check it is not exposing more than intended.

## DynamoDB / IAM

- Denials arrive as `AccessDeniedException` — loud, which is good. But an
  attribute-condition denial on a `Query` can also present as an empty result
  in some SDK wrappers; check the raw error.
- `dynamodb:Attributes` without `dynamodb:Select: SPECIFIC_ATTRIBUTES` is
  bypassable by requesting the whole item. Always pair them.
- IAM is eventually consistent. A freshly attached policy may take seconds to
  take effect; a test that runs immediately after provisioning can pass
  spuriously.

## MongoDB

- The built-in `read` role covers every collection, including ones created
  later. Always use a custom role with named collections.
- `$project` in application code is not enforcement. Only a server-side view,
  granted alone, restricts fields.

## Migration idempotency

If these statements may be applied forward against a live cluster — and they
will be — every one of them must be safe to run twice:

- `create table if not exists`, `create user if not exists`,
  `create role if not exists` (or `DO $$ ... IF NOT EXISTS $$` where the engine
  has no such clause; Postgres `CREATE ROLE` does not).
- **`drop policy if exists` before `create policy`.** Postgres has no
  `CREATE POLICY IF NOT EXISTS`, and re-running must neither fail nor leave a
  stale policy behind.
- Guarded seeds (`insert ... on conflict do nothing`, or a `where not exists`).
- `revoke` before `grant`, so a re-run converges on the intended privilege set
  rather than accumulating whatever was there before.
- Roles and users are usually **cluster-scoped**, so they survive a schema drop
  and are already present the second time. Never assume a fresh database means
  fresh roles.
