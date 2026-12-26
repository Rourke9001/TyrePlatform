#!/usr/bin/env bash
set -euo pipefail
LC_ALL=C

if [ "$#" -ne 2 ] || [[ "$1" != create && "$1" != drop ]]; then
  echo "usage: PSQL=<superuser psql that names no database> bash scripts/database.sh <create|drop> <name>" >&2
  exit 2
fi
: "${PSQL:?PSQL is a superuser psql command that names no database}"
name=$2
mark='made by make db-reset'

refuse() {
  echo "database.sh: $*" >&2
  exit 1
}
sql() { $PSQL -d postgres -v ON_ERROR_STOP=1 -qAt "$@"; }

[[ "$name" =~ ^[a-z][a-z0-9_]{0,39}$ ]] ||
  refuse "'$name' is no name for PG_DB: use small letters, digits and _, a letter first, 40 at most"
if [[ "$name" =~ ^(postgres|template[01])$|_(provision|demo|trip_migration|standin)$ ]]; then
  refuse "'$name' is taken, by Postgres or by the provisioning test"
fi

if [ "$1" = create ]; then
  [ -z "$(sql -c "SELECT 1 FROM pg_database WHERE datname = '$name'")" ] || exit 0
  sql -c "CREATE DATABASE $name" -c "COMMENT ON DATABASE $name IS '$mark'"
  echo "made the database $name"
  exit 0
fi

[ "$name" != tyre ] || refuse "tyre belongs to no run, so it stays"
found=$(sql -c "SELECT COALESCE(shobj_description(oid, 'pg_database'), 'none') FROM pg_database WHERE datname = '$name'")
[ -z "$found" ] || [ "$found" = "$mark" ] || refuse "make db-reset did not make $name, so it stays"
drops=(-c "SET client_min_messages = warning")
for db in "$name" "${name}_provision" "${name}_demo" "${name}_trip_migration" "${name}_standin"; do
  drops+=(-c "DROP DATABASE IF EXISTS $db WITH (FORCE)")
done
sql "${drops[@]}"
roles=$(sql -c "SELECT rolname FROM pg_roles WHERE rolname IN ('${name}_owner', '${name}_admin')")
for role in $roles; do
  sql -c "DROP OWNED BY $role" -c "DROP ROLE $role"
done
echo "dropped the database $name, and what a stopped provisioning test left of its own"
