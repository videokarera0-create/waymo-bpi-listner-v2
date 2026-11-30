#!/usr/bin/env bash
# Spins up a throw-away local Postgres, loads minimal Supabase stubs + ALL project migrations,
# then runs bpi_sql_test.sql. Needs Postgres server binaries (initdb/pg_ctl) and a non-root user.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
MIG="$HERE/../../../supabase/migrations"
PGBIN="$(ls -d /usr/lib/postgresql/*/bin | tail -1)"
DIR="$(mktemp -d)"; chmod 777 "$DIR"
RUN="$PGBIN/initdb -D $DIR/data -A trust -U postgres >/dev/null && $PGBIN/pg_ctl -D $DIR/data -o '-p 54329 -k $DIR' -l $DIR/log -w start >/dev/null"
if [ "$(id -u)" = 0 ]; then
  id pgtest >/dev/null 2>&1 || useradd -m pgtest
  chown -R pgtest "$DIR"; su pgtest -c "$RUN"
else bash -c "$RUN"; fi
trap "$( [ "$(id -u)" = 0 ] && echo "su pgtest -c" ) $PGBIN/pg_ctl -D $DIR/data -m immediate stop >/dev/null 2>&1 || true" EXIT
export PGOPTIONS="-c client_min_messages=warning"; PSQL="psql -h $DIR -p 54329 -U postgres -v ON_ERROR_STOP=1 -q -X"
$PSQL -d postgres -c "create database t" >/dev/null
$PSQL -d t -f "$HERE/stubs.sql"
for f in $(ls "$MIG"/*.sql | sort); do
  case "$f" in *storage_buckets*|*seed_data*) continue;; esac   # need Supabase storage schema
  $PSQL -d t -f "$f" >/dev/null
done
$PSQL -d t -c "create table if not exists public.payment_methods_check(i int)" >/dev/null
(cd "$HERE" && $PSQL -d t -f bpi_sql_test.sql)
