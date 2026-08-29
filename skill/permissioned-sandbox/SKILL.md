---
name: permissioned-sandbox
description: Use when adding a low-trust experiment or sandbox tier to an existing application so prototype or AI-generated code can read real data but is architecturally unable to write it. Enforcement lives in the data layer — database grants, IAM policy, or a scoped token — never in application code.
---

# Permissioned sandbox

## The invariant

Everything below is an implementation of one sentence:

> **Two deploy units, two credentials, and no path by which the low-trust unit
> obtains the high-trust one — with the read-only restriction enforced by the
> data layer, not by application code.**

Read it as four separate obligations, because a design can satisfy three and be
worthless:

1. **Two deploy units.** The sandbox builds, deploys, and runs separately from
   the trusted app. Same repository is fine; same process is not.
2. **Two credentials.** The store issues a distinct identity to each unit. The
   sandbox's identity can read a named subset and cannot write anything.
3. **No path between them.** The privileged credential is not present in the
   sandbox's environment, not resolvable from its build graph, and not
   reachable through a shared module, shared secret store binding, or shared
   client library that happens to hold both.
4. **The data layer refuses the write.** Not a wrapper, not a code review, not a
   lint rule — the store itself returns an error (or, on some engines, zero
   affected rows) when the sandbox attempts a write.

If your design satisfies all four, the pattern holds regardless of language,
framework, or store. If it satisfies fewer, you have a convention, and a
convention is defeated by one import statement.

## Step 0 — decide whether the pattern applies at all

Do this before writing any code. Read
`references/choosing-your-enforcement-point.md` and answer its questions for
your store. The pattern **does not apply**, and you should stop, when any of
these is true:

- **The sandbox needs to write.** A feature that must persist anything is not a
  sandbox feature. Either give it its own store (its own database, schema, or
  table that the trusted app treats as untrusted input), or design it as a
  trusted feature from the start. Do not carve a write exception into the
  restricted credential; the moment it exists, everything downstream of it is
  trusted again.
- **Your store cannot express a credential that is structurally unable to
  write.** In-process stores (SQLite, embedded key-value stores, an in-memory
  cache the process owns) generally cannot: whoever opens the file or the
  handle can write to it. Process and filesystem separation is the substitute,
  and if you cannot arrange that, this pattern **cannot be built** on that
  store.
- **Your threat model includes an attacker with deploy-secret access.** This
  pattern defends against code, not against people or processes that can read
  your secret store. Someone who can read the trusted app's environment already
  has the privileged credential and the boundary is irrelevant to them.
- **The sandbox reaches data only through your own API and that API cannot
  issue a read-only scope.** Then the boundary does not exist yet. Building the
  read-only scope is the work; the sandbox comes after.

## Why middleware is not the alternative

The common counter-proposal is to route the sandbox's queries through a wrapper
that rejects writes: an ORM middleware, a query interceptor, a "safe client"
module.

It cannot survive its own threat model. The sandbox is running code you do not
fully trust — that is the entire premise. That code can import the underlying
data client directly, open its own connection with the same credential, and the
middleware never runs. You have not built a boundary; you have built a default
that any line of code can opt out of, silently, with no diff that looks
alarming.

The test is mechanical: **ask whether the restriction still holds for code that
did not go through your wrapper.** If the answer is no, it is not a boundary.

Middleware is a reasonable *second* layer on top of a data-layer boundary — it
gives better error messages and catches mistakes earlier. It is not a
substitute for one.

## The steps

Engine-neutral. Use the recipe files for the syntax.

1. **Inventory exactly what the sandbox must read.** Name fields, not whole
   tables or collections. Write the list down; it becomes the grant. Anything
   not on the list is denied by default — grant what is needed rather than
   revoking what is not.
2. **Identify sensitive fields and containers that must stay invisible.**
   Secrets, tokens, PII, internal cost or margin figures. These are excluded
   from the grant entirely, not filtered in application code.
3. **Create the restricted credential** using the recipe for your store
   (`references/recipes-sql.md`, `references/recipes-nosql-and-api.md`). Give
   it read access to the inventory from step 1 and nothing else — no writes, no
   schema changes, no privilege changes, no access to ungranted containers.
4. **Make the privileged client unresolvable from the sandbox's build.** Put
   each credential behind its own module/package/service and let only the
   corresponding deploy unit depend on it. Beware of dependency resolution that
   walks up a directory tree (Node's `node_modules`, Python's path, Go's
   workspaces): a dependency declared at the repository root is resolvable from
   every unit inside it and quietly defeats this step. Add a test that asserts
   the privileged module is not importable from the sandbox.
5. **Give the sandbox its own deploy unit holding only its own credential.**
   See `references/deploy-separation.md` for the primitive on your platform.
   The privileged credential must not appear in the sandbox's environment at
   all — not commented out, not for "local dev only".
6. **Verify by attempting writes and reading what comes back.** Next section.

## The verification checklist

Write these as tests that run against a real instance, using the sandbox
credential. Each must be *attempted* and *refused*:

- [ ] create a row / insert a document / put an item
- [ ] update an existing one
- [ ] delete one
- [ ] change the schema (add a column, create a table/collection/index)
- [ ] change privileges (grant itself write access; attach a policy)
- [ ] read a field that was not granted — including via a wildcard read
- [ ] read a table/collection/table-ARN that was not granted
- [ ] confirm the trusted credential can still do all of the above

Two cautions:

- **Error text varies by engine, so assert on behaviour, not on strings.** Pin
  to a code where one exists, and keep the message assertion loose.
- **Some engines refuse silently.** A denied update can return "0 rows
  affected" and raise nothing, which is indistinguishable from "nothing
  matched". A test that only asserts "an error was thrown" will report a
  blocked write as a success. **Assert on affected-row counts as well as
  exceptions, and re-read the row to confirm it is unchanged.**
  `references/gotchas.md` covers the engine-specific cases.

## Reference files

- `references/choosing-your-enforcement-point.md` — where does the sandbox get
  data, and can your store express the credential this needs? Capability table
  per engine, plus the honest exits.
- `references/recipes-sql.md` — working, parameterised snippets for Postgres,
  MySQL/MariaDB, SQL Server, and Oracle, with the reasoning kept in comments.
- `references/recipes-nosql-and-api.md` — MongoDB, DynamoDB, Firestore,
  BigQuery/Snowflake, and the API-token case when the sandbox has no direct
  data access.
- `references/gotchas.md` — silent denials, wildcard reads, error codes that
  collide, and migration idempotency.
- `references/deploy-separation.md` — how each platform actually keeps the two
  credentials apart, and the connection-pooling caveat.

## The honest limits

- **This defends against application-layer mistakes, not against credential
  disclosure.** A leaked credential is a leaked credential. If the sandbox's
  read-only credential leaks, an attacker can read what the sandbox can read.
  If the privileged one leaks, the boundary is irrelevant. Rotate, scope, and
  audit as you would anyway.
- **Agent instruction files are ergonomics, not enforcement.** `AGENTS.md`,
  `CLAUDE.md`, `.cursorrules`, system prompts, and code comments telling an
  agent not to write are **not a security boundary** — they are hints that make
  the right thing easier and the wrong thing louder. The grant is the boundary.
  If the instruction file disappeared, nothing about your safety should change.
- **This is not a sandbox for arbitrary code execution.** It constrains what a
  credential can do to your data. It does not constrain CPU, memory, network
  egress, or filesystem access. If you are running genuinely untrusted code,
  you need process or VM isolation as well.
- **A sandbox feature that needs to write needs a different design.** Repeating
  it because it is the failure everyone reaches for: promote the feature into
  the trusted tier, or give it a store of its own.
