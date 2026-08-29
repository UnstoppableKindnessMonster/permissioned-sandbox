# Choosing your enforcement point

A decision procedure. Answer in order; stop as soon as an exit fires.

## 1. How does the sandbox reach data?

**A. It opens a direct connection to the database.**
Enforcement point: the database's own authorization system — a distinct login
role/user with read-only, scoped privileges. This is the strongest case, and
the one the recipes cover in most detail. Go to question 2.

**B. It uses an ORM or data-access library against the same database.**
The ORM is *not* the enforcement point, no matter how it is configured. It is
still question A: the ORM's connection string carries a credential, and that
credential is the boundary. Configure the ORM to use the restricted credential,
then verify by attempting a write through the ORM *and* through the ORM's raw
query escape hatch, which every ORM has. Go to question 2.

**C. It calls your own API / service, with no database credential at all.**
Enforcement point: the token scope your API issues. The database boundary is
irrelevant to the sandbox because it never holds a database credential — but
the API now holds all the trust, so the token it accepts from the sandbox must
be structurally incapable of causing a write on *any* endpoint. See "API-only"
in `recipes-nosql-and-api.md`. Exit condition below.

**D. It calls a third-party API (Stripe, Salesforce, GitHub, …).**
Enforcement point: that vendor's key scoping. Most mature APIs issue read-only
keys. Issue one for the sandbox deploy unit; never reuse the trusted key. If
the vendor has no read-only key type, the sandbox cannot use that vendor
directly — proxy it through your own API and apply case C.

**E. It reads a snapshot, export, or replica.**
Enforcement point: none needed for the source, because writes cannot reach it.
This is a legitimate alternative to the whole pattern and is often the simplest
answer: give the sandbox a read replica with a read-only credential, or a
periodically refreshed copy. The costs are staleness and a second copy of your
data (with the same PII and retention obligations as the original). Field
exclusion still matters — strip sensitive columns during the export rather than
copying them and hiding them.

## 2. Can your store express the credential this needs?

Three capabilities matter. Only (a) is mandatory; (b) and (c) determine how
much of the pattern survives.

| Store | (a) read-only credential | (b) field/column restriction | (c) row restriction |
| --- | --- | --- | --- |
| PostgreSQL | Yes — role with `SELECT` only | Yes — column-list `GRANT` | Yes — RLS policies |
| MySQL / MariaDB | Yes — user with `SELECT` only | Yes — column-list `GRANT` | No native RLS; views only |
| SQL Server | Yes — database user + `GRANT SELECT` | Yes — column `GRANT`/`DENY` | Yes — `CREATE SECURITY POLICY` |
| Oracle | Yes — user with `SELECT` object privs | Yes — column privs are write-only¹; use views | Yes — VPD / fine-grained access control |
| SQLite | **No** — file-level only | No | No |
| MongoDB | Yes — custom role, `find` action | Partial — read-only views or `$project` | Partial — views with a filter |
| DynamoDB | Yes — IAM identity-based policy | Yes — `dynamodb:Attributes` condition | Yes — `dynamodb:LeadingKeys` condition |
| Firestore | Yes — security rules (client SDKs) | Yes — per-field rules | Yes — per-document rules |
| BigQuery | Yes — `roles/bigquery.dataViewer` | Yes — column-level policy tags | Yes — row access policies |
| Snowflake | Yes — role with `SELECT` only | Yes — masking policies | Yes — row access policies |
| API only | Depends on your token design | Depends | Depends |

¹ Oracle grants column privileges for `INSERT`/`UPDATE`/`REFERENCES`, not for
`SELECT`. Column hiding on Oracle is done with a view (or Data Redaction /
Virtual Private Database column masking), not with a `SELECT` grant.

If your store answers **no** to (a), the pattern **cannot be built** on it as
written. Go to the exits.

If it answers yes to (a) but no to (b), you can still keep the sandbox
read-only, but you cannot hide a column from it with a grant. Use a view that
selects only the permitted columns, grant the sandbox `SELECT` on the view and
nothing on the base table, and confirm the sandbox has no privilege on the base
table — a view is only as good as the grants beneath it.

## 3. The honest exits

**SQLite (and any in-process/embedded store).** There is no in-process
credential separation: a process that can open the file can write to it, and
`PRAGMA query_only` is set by the connection itself, so untrusted code in the
same process can unset it. Your options, in order of strength:

1. Run the sandbox as a separate OS process/container as a separate user, with
   the database file mounted read-only (filesystem permissions, or a read-only
   bind mount). This satisfies the invariant — the credential is the file
   handle, and the OS enforces it.
2. Give the sandbox a copy, refreshed on a schedule (question 1E).
3. Put a service in front of the file and apply case 1C.

If you can do none of these, **the pattern does not apply** — say so out loud
rather than shipping a `query_only` pragma and calling it a boundary.

**API-only, with no read-only scope.** If your API issues one kind of token and
that token can write, there is no boundary to configure. The work is to add a
scope (or a separate read-only key type), enforce it in the API's
authorization layer, and *then* build the sandbox. The check that matters:
**can a holder of the sandbox's token cause a write through any endpoint,
including indirect ones — a "preview" that logs, a search that records
analytics, a GET that lazily creates?** If yes, the scope is not the boundary
yet.

**Managed platforms that only hand out one connection string.** Some hosted
databases expose a single owner-level credential and no way to create
additional roles. Check first — most now support it. If yours genuinely does
not, you are in the same position as SQLite: use a replica, a proxy service, or
move.

## 4. What is never the enforcement point

- **Middleware, interceptors, ORM hooks, or a "safe client" wrapper.** The
  sandbox can import the underlying driver directly and bypass all of it. Good
  as a second layer, useless as the only one.
- **Code review, lint rules, CI checks.** They constrain the code you see, not
  the code that runs.
- **Agent instruction files** (`AGENTS.md`, `CLAUDE.md`, `.cursorrules`,
  system prompts). Ergonomics.
- **Network policy.** Keeping the sandbox off a subnet is a useful control, but
  the moment it is allowed to reach the database at all, network policy says
  nothing about what it may do there.
