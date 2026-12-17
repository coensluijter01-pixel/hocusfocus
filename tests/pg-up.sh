#!/bin/bash
# Lokale Postgres met beide migraties opstarten
PGBIN=/usr/lib/postgresql/16/bin
if [ ! -f /tmp/pgdata/PG_VERSION ]; then
  rm -rf /tmp/pgdata; mkdir -p /tmp/pgdata; chown postgres /tmp/pgdata
  su postgres -c "$PGBIN/initdb -D /tmp/pgdata -A trust >/dev/null"
  NEW=1
fi
su postgres -c "$PGBIN/pg_ctl -D /tmp/pgdata -o '-k /tmp -p 5544' -l /tmp/pg.log start" >/dev/null 2>&1; sleep 2
if [ -n "$NEW" ]; then
  psql -h /tmp -p 5544 -U postgres -q -c "create schema extensions; create role anon nologin; create role authenticated nologin; grant usage on schema public to anon, authenticated;"
  for f in "$(dirname "$0")"/../supabase/migrations/*.sql; do psql -h /tmp -p 5544 -U postgres -q -v ON_ERROR_STOP=1 -f $f 2>&1 | grep -v NOTICE; done
fi
