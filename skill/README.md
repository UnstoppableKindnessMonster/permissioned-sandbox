# The `permissioned-sandbox` skill

An installable, store-agnostic skill for adding a low-trust experiment tier to
an existing application — so prototype or AI-generated code can read real data
but is architecturally unable to write it.

It leads with the invariant, not with a technology:

> Two deploy units, two credentials, and no path by which the low-trust unit
> obtains the high-trust one — with the read-only restriction enforced by the
> data layer, not by application code.

Postgres grants and row-level security are one implementation. So are MySQL
column grants, SQL Server security policies, MongoDB custom roles, DynamoDB IAM
conditions, BigQuery and Snowflake policies, and a read-only API token when the
sandbox has no direct data access. The skill also says plainly when the pattern
**cannot** be applied — which, for a store that cannot express a credential
structurally unable to write, is the most useful thing it can tell you.

## Install

Copy the `permissioned-sandbox/` directory into your skills directory:

```bash
# Globally, for all your projects
cp -R permissioned-sandbox ~/.claude/skills/

# Or per project
cp -R permissioned-sandbox /path/to/your/project/.claude/skills/
```

Then ask your agent to apply the permissioned sandbox pattern, and it will pick
the skill up by its description.

## Contents

```
permissioned-sandbox/
  SKILL.md                                    the invariant, the steps, the limits
  references/
    choosing-your-enforcement-point.md        does this apply to your store at all?
    recipes-sql.md                            Postgres, MySQL/MariaDB, SQL Server, Oracle
    recipes-nosql-and-api.md                  MongoDB, DynamoDB, Firestore, BigQuery,
                                              Snowflake, and the API-token case
    gotchas.md                                silent denials, colliding error codes,
                                              wildcard reads, migration idempotency
    deploy-separation.md                      Vercel, AWS, GCP, Kubernetes, Compose,
                                              and the connection-pooling caveat
```

Every file is plain Markdown with no frontmatter beyond `SKILL.md`'s `name` and
`description`, so any agent — or any human — can read it directly. There is no
build step and nothing to install.

## Relationship to this repository

This repository is a worked reference implementation of the pattern, using
Next.js and Postgres, under `example/`. Neither of those is load-bearing; the
skill is not limited to them.

This repository's own `.claude/skills/` holds two **different** skills
(`experiment-feature` and `promote-to-core`) which are scoped to this
repository's structure and are not intended to be installed elsewhere. The
skill in this directory is the transferable one.
