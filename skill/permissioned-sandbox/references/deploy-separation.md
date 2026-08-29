# Deploy separation

The invariant again, this time as a deployment question:

> Two deploy units, two credentials, and **no path by which the low-trust unit
> obtains the high-trust one**.

The data-layer grant decides what the sandbox's credential *can do*. This file
is about making sure the sandbox never holds the other one. Each platform has a
specific primitive; naming it is the whole job.

## Vercel

- **Environment variables are per project, not per repository.** A single
  project holding both connection strings puts both in every function's
  environment, and any code in that project can read either. So: **the sandbox
  must be its own Vercel project**, even if it lives in the same repository as
  a second root directory.
- **Preview deployments inherit their project's Preview-scoped variables.** A
  preview of the sandbox project gets the sandbox's variables — correct. But a
  preview built from the *trusted* project gets the trusted variables even for a
  branch that only touches sandbox code. Split the projects; do not rely on
  branch conventions.
- Set the restricted credential on the sandbox project for all three
  environments (Production, Preview, Development) and never add the privileged
  one there, not even temporarily.
- `vercel env pull` writes whatever the linked project holds into a local
  file — so a developer linked to the trusted project has the privileged
  credential locally. That is expected; the point is that the sandbox project's
  pull can never produce it.

## AWS

- The enforcement primitive is the **IAM resource policy on the secret** (or
  the identity policy on the role). The sandbox's execution role —
  Lambda, ECS task role, EC2 instance profile — is granted
  `secretsmanager:GetSecretValue` on the sandbox secret's ARN **only**. No
  wildcard ARNs; `arn:aws:secretsmanager:...:secret:sandbox/*` is acceptable,
  `secret:*` is not.
- **Prefer RDS IAM database authentication over a static password.** The
  sandbox role gets `rds-db:connect` on
  `arn:aws:rds-db:REGION:ACCOUNT:dbuser:DB_RESOURCE_ID/sandbox_reader` and on no
  other `dbuser` — so the credential is short-lived, issued per connection, and
  scoped to one database user by IAM. There is then no long-lived password for
  the sandbox to leak or for anyone to paste into the wrong place.
- Give the sandbox its **own execution role**. Two functions sharing a role
  share everything the role can do.
- If both apps live in one account, consider an explicit `Deny` on the trusted
  secret's ARN in the sandbox role, so a later broad grant cannot silently
  widen it.

## Google Cloud

- The enforcement primitive is `roles/secretmanager.secretAccessor` **bound on
  the individual secret**, not on the project.
- **The common misconfiguration:** granting `secretAccessor` at the project
  level. It reads as "this service can use Secret Manager" and actually means
  "this service can read every secret in the project", including the trusted
  connection string. Bind per-secret:

  ```
  gcloud secrets add-iam-policy-binding sandbox-db-url \
    --member="serviceAccount:sandbox@PROJECT.iam.gserviceaccount.com" \
    --role="roles/secretmanager.secretAccessor"
  ```

- Give the sandbox its **own service account**, not the default compute service
  account, which tends to accumulate broad project roles.
- For Cloud SQL, the equivalent of RDS IAM auth is IAM database
  authentication plus the Cloud SQL Auth Proxy; the sandbox service account is
  granted `roles/cloudsql.instanceUser` and mapped to the restricted database
  user.

## Kubernetes

- The primitive is **separate namespaces plus RBAC on Secrets**. The sandbox
  Deployment runs in its own namespace with its own ServiceAccount; a Role in
  that namespace grants `get` on the sandbox Secret only, and no RoleBinding
  gives it anything in the trusted namespace.
- **NetworkPolicy is not the boundary here.** It controls which pods can reach
  which endpoints — useful, but both apps legitimately reach the same database.
  It says nothing about which credential a pod holds or what that credential
  may do.
- Nor are `resources`, `securityContext`, or Pod Security Standards. They
  constrain the process, not the credential.
- If you use an external secrets operator, check the sync scope: a
  ClusterSecretStore that mirrors an entire secret path into a namespace can
  reintroduce the privileged credential without anyone editing a manifest.

## Docker Compose / plain containers

- Two services, two `environment` blocks (or two `env_file` entries, or two
  `secrets` entries). Never a shared `.env` at the project root that Compose
  interpolates into both — that is the single-credential failure in its
  simplest form.

  ```yaml
  services:
    core:
      env_file: [./env/core.env]        # holds the privileged URL
    sandbox:
      env_file: [./env/sandbox.env]     # holds the restricted URL, and only it
  ```

- Both files stay out of version control; both are also the local development
  equivalent of the platform primitives above, so keep the same discipline.

## Connection pooling

- **Safe:** each app holds its own credential and maintains its own pool, and
  no connection ever switches identity. This is the default and what you want.
- **Not safe by default:** a single shared pool where the application switches
  role per request (Postgres `SET ROLE`, MySQL proxy user switching). In
  transaction-mode pooling — PgBouncer's default, and what most serverless
  poolers use — session state including the current role can leak between
  clients, so a request can inherit a previous request's identity. If you must
  switch roles per request, use **session-mode pooling** or, better, **separate
  pools with separate credentials**, which is the pattern this skill is about
  anyway.
- Serverless environments multiply connections; use the platform's pooler
  (RDS Proxy, Cloud SQL connectors, the provider's pooled connection string) —
  but give each app its own pooler endpoint or its own pooler user, so the two
  identities are still distinct at the pooler.

## What this section is and is not

Everything above is a **credential-delivery** control. It decides which secret
lands in which environment. It is not a second security layer: if the sandbox
somehow obtains the privileged credential, none of these platform mechanisms
stop it from using it, because the database will happily accept a valid
credential from anywhere it is presented.

The security boundary remains the grant. Deploy separation is what keeps the
right credential in the right place so the grant is the one that applies.
