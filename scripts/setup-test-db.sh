#!/usr/bin/env bash
# Recreate the test database and bring it to the current migration.
# Destructive by design: the suite truncates between tests and assumes a known
# schema, so it starts from nothing every time.
set -euo pipefail

HOST="${PGHOST:-localhost}"
PORT="${PGPORT:-5435}"
USER="${PGUSER:-movieo}"
DB="${TEST_DB:-movieo_test}"

export PGPASSWORD="${PGPASSWORD:-movieo}"

echo "Recreating $DB on $HOST:$PORT"
psql -h "$HOST" -p "$PORT" -U "$USER" -d postgres -q \
  -c "DROP DATABASE IF EXISTS $DB;" \
  -c "CREATE DATABASE $DB OWNER $USER;"

DATABASE_URL="postgres://$USER:$PGPASSWORD@$HOST:$PORT/$DB" npm run --silent migration:run >/dev/null
echo "$DB is migrated and ready"
