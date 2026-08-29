#!/usr/bin/env bash
# Drop the public schema and re-apply. Roles are cluster-scoped and
# deliberately survive this, so every reset re-runs the CREATE ROLE guards
# in 0003 against roles that already exist — the exact case they exist for.
set -euo pipefail

DB_URL="${SUPERUSER_DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

psql "$DB_URL" -v ON_ERROR_STOP=1 -q -c 'drop schema if exists public cascade; create schema public;'
exec "$ROOT/scripts/db-apply.sh"
