# Recipes: document stores, warehouses, and API-only access

Same two identities as `recipes-sql.md`: `trusted_writer` for the existing
application, `sandbox_reader` for the low-trust unit.

## MongoDB

The enforcement point is a **custom role granting only the `find` action** on
named collections, attached to a user that exists only for the sandbox. Each
application gets its own connection string; the sandbox never sees the other.

```js
// Run as a user with userAdmin on the target database.
use app

db.createRole({
  role: "sandboxRead",
  privileges: [
    {
      // Named collection, single action. No insert, update, remove,
      // createIndex, collMod, or dropCollection.
      resource: { db: "app", collection: "projects" },
      actions: ["find"]
    }
    // "secrets" is absent entirely — not listed with fewer actions, absent.
  ],
  roles: []
})

db.createUser({
  user: "sandbox_reader",
  pwd: passwordPrompt(),
  roles: [{ role: "sandboxRead", db: "app" }]
})
```

Do **not** reach for the built-in `read` role: it grants `find` on *every*
collection in the database, including ones added later. Name your collections.

**Field-level restriction is weaker here than a column grant.** MongoDB
privileges are per collection, not per field. The server-side option is a
read-only view:

```js
db.createView(
  "projects_public",     // the view
  "projects",            // the source collection
  [{ $project: { _id: 1, name: 1, description: 1, createdAt: 1, updatedAt: 1 } }]
)
```

Then grant `find` on `projects_public` and **nothing on `projects`**. Views are
read-only by definition (writes to a view are rejected by the server), and the
`$project` is applied server-side, so the excluded fields never leave the
database. But this only holds if the view is the *only* thing granted — if the
role also lists the base collection, the view restricts nothing. Also note that
`$project` in application code is not enforcement at all; it is the sandbox
asking politely.

Aggregation with `$out` or `$merge` writes, and `$lookup` reads other
collections. Both are covered: `$out`/`$merge` need write actions the role does
not have, and `$lookup` needs `find` on the target collection, which the role
grants only where you listed it.

## DynamoDB

IAM is the enforcement point, and it is genuinely strong here — the sandbox's
execution role simply has no write action available.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "SandboxReadProjects",
      "Effect": "Allow",
      "Action": [
        "dynamodb:GetItem",
        "dynamodb:BatchGetItem",
        "dynamodb:Query"
      ],
      "Resource": [
        "arn:aws:dynamodb:us-east-1:111122223333:table/projects",
        "arn:aws:dynamodb:us-east-1:111122223333:table/projects/index/*"
      ],
      "Condition": {
        "ForAllValues:StringEquals": {
          "dynamodb:Attributes": [
            "id",
            "name",
            "description",
            "createdAt",
            "updatedAt"
          ]
        },
        "StringEqualsIfExists": {
          "dynamodb:Select": "SPECIFIC_ATTRIBUTES"
        }
      }
    }
  ]
}
```

What each part does:

- No `PutItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem`,
  `CreateTable`, `UpdateTable`, or `DeleteTable` appears, and IAM is
  default-deny, so every write is refused with `AccessDeniedException`.
- `dynamodb:Attributes` with the `ForAllValues:StringEquals` set operator
  restricts which attributes may be named in a request. `internal_cost` is not
  listed, so any request naming it is denied.
- `dynamodb:Select: SPECIFIC_ATTRIBUTES` is what stops the sandbox from asking
  for the whole item and getting the excluded attribute anyway. Without it, the
  attribute condition can be sidestepped by simply not projecting.
  `StringEqualsIfExists` keeps `GetItem` (which has no `Select` parameter)
  working.
- `Query` is allowed but `Scan` is not; add `dynamodb:Scan` only if the sandbox
  genuinely needs it, and expect the cost.

Row restriction, if you need it, is the `dynamodb:LeadingKeys` condition key,
which limits requests to items whose partition key matches a value (typically
`${aws:userid}` or a fixed tenant). Attach this policy to the sandbox's own
execution role — a separate Lambda/ECS/EC2 role from the trusted app's — and
add an explicit `Deny` on the trusted app's table ARNs if the two share any
role hierarchy.

## Firestore

Firestore security rules are per-document and per-field, and are a real
boundary — **for client SDK access only**.

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /projects/{projectId} {
      allow read: if request.auth != null
                  && request.auth.token.tier == 'sandbox';
      allow write: if false;
    }
    match /secrets/{secretId} {
      allow read, write: if false;
    }
  }
}
```

**The caveat that decides everything: the Admin SDK bypasses security rules
entirely.** A service account with `roles/datastore.user` writes whatever it
likes, rules or not. So for this pattern:

- The sandbox must **not** hold Admin SDK credentials or a service-account key.
  It authenticates as a client, with a custom claim identifying it.
- If your sandbox is server-side and must use a service account, rules are not
  your boundary — use IAM instead: bind the sandbox's service account to
  `roles/datastore.viewer` (read-only) on the database, and never to
  `datastore.user`. Note that `datastore.viewer` is database-wide; per-field
  restriction is not available that way, so exclude sensitive fields by keeping
  them in a separate collection.

## BigQuery and Snowflake

Both are mature fits: read-only roles, column-level policy, and row-level
policy are all first-class.

**BigQuery.** Grant the sandbox's service account `roles/bigquery.dataViewer`
on the *dataset* (not the project), plus `roles/bigquery.jobUser` on the
project so it can run queries. Column restriction uses policy tags from Data
Catalog: tag the sensitive column, and simply do not grant the sandbox
`roles/datacatalog.categoryFineGrainedReader` on that tag — queries touching
the column then fail. Row restriction:

```sql
CREATE OR REPLACE ROW ACCESS POLICY sandbox_rows
ON `my_project.app.projects`
GRANT TO ("serviceAccount:sandbox@my-project.iam.gserviceaccount.com")
FILTER USING (deleted_at IS NULL);
```

**Snowflake.**

```sql
create role if not exists sandbox_reader;
grant usage on database app to role sandbox_reader;
grant usage on schema app.public to role sandbox_reader;
grant usage on warehouse sandbox_wh to role sandbox_reader;

-- Read only. No insert/update/delete/ownership.
grant select on table app.public.projects to role sandbox_reader;
-- app.public.secrets: no grant.

grant role sandbox_reader to user sandbox_svc;

-- Column restriction: a masking policy applied to the sensitive column.
create masking policy if not exists mask_internal_cost as (val number)
  returns number ->
  case when current_role() in ('TRUSTED_WRITER') then val else null end;

alter table app.public.projects
  modify column internal_cost set masking policy mask_internal_cost;

-- Row restriction.
create row access policy if not exists sandbox_rows as (deleted_at timestamp_ntz)
  returns boolean ->
  current_role() in ('TRUSTED_WRITER') or deleted_at is null;

alter table app.public.projects
  add row access policy sandbox_rows on (deleted_at);
```

Snowflake masking returns a masked value rather than raising, so the sandbox
sees `NULL` where a column grant would have raised. Prefer excluding the column
by granting on a view when "cannot read it at all" matters more than "reads it
as null".

## API-only: the boundary is a token scope

When the sandbox has no direct data access, the enforcement point is the scope
of the token your API issues it. Requirements:

1. **A distinct token type or scope that cannot cause a write**, issued to the
   sandbox deploy unit. A read-only OAuth scope, or a separate API key class
   with a read-only permission set.
2. **Enforced in the API's authorization layer**, at the point where the
   request is authorized — not by routing the sandbox to a subset of endpoints,
   because endpoints are just URLs and the token works on all of them.
3. **Issued to the deploy unit, never to a human's local `.env`.** A read-only
   token pasted into a developer machine alongside the write token defeats the
   separation the moment someone runs the sandbox locally with the wrong one.
4. **Field restriction happens server-side**, by the API returning a narrower
   representation for read-only tokens — not by the sandbox choosing not to
   display fields.

The check that decides whether you have a boundary:

> **Can a holder of the sandbox's token cause a write through *any* endpoint?**

Test it exhaustively, including the indirect paths people forget: a `POST
/search` that records the query, a preview or export endpoint that writes an
audit row, a `GET` that lazily creates a record on first access, a webhook
registration, a file upload, a rate-limit counter that persists. If any of them
succeeds, the scope is not yet the boundary — fix the API before shipping the
sandbox.
