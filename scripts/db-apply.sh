#!/usr/bin/env bash
# Apply every migration in order, then the seed. Idempotent by design:
# this is the same forward-application path a real deployment uses, which
# is why 0003 guards its CREATE ROLE statements.
set -euo pipefail

DB_URL="${SUPERUSER_DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

for f in "$ROOT"/db/migrations/*.sql; do
  echo "applying $(basename "$f")"
  psql "$DB_URL" -v ON_ERROR_STOP=1 -q --single-transaction -f "$f"
done

if [ -f "$ROOT/db/seed.sql" ]; then
  echo "applying seed.sql"
  psql "$DB_URL" -v ON_ERROR_STOP=1 -q --single-transaction -f "$ROOT/db/seed.sql"
fi

echo "database ready"
