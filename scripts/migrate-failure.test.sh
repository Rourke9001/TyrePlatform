#!/usr/bin/env bash
set -euo pipefail
export MSYS_NO_PATHCONV=1
here=$(cd "$(dirname "$0")" && pwd)

fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }
image() {
  local found
  found=$(tr -d '\r' <"$here/../docker-compose.yml" | sed -nE "s#^ +image: ($1.*)#\1#p")
  [[ "$found" == "$1"*@sha256:* ]] || fail "docker-compose.yml pins no single $1 image"
  echo "$found"
}
postgres=$(image postgres:)
migrator=$(image migrate/migrate:)
label=(${CHECK_RUN:+--label "check-run=$CHECK_RUN"})

work=$(mktemp -d)
if command -v cygpath >/dev/null 2>&1; then work=$(cygpath -m "$work"); fi
server=""
cleanup() {
  [ -z "$server" ] || docker rm -fv "$server" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

server=$(docker run -d ${label[@]+"${label[@]}"} -e POSTGRES_PASSWORD=postgres "$postgres") || fail "Postgres did not start"
sql() { docker exec -i "$server" psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 -At "$@"; }
for _ in $(seq 60); do
  if sql -c "SELECT 1" >/dev/null 2>&1; then break; fi
  sleep 0.5
done
sql -c "SELECT 1" >/dev/null || fail "Postgres did not answer"

migrate() {
  local folder=$1 db=$2
  shift 2
  docker run --rm ${label[@]+"${label[@]}"} --network "container:$server" -v "$work/$folder:/migrations:ro" "$migrator" \
    -path=/migrations -database "postgres://postgres:postgres@127.0.0.1:5432/$db?sslmode=disable" "$@" 2>&1
}
catalogue() {
  sql -d "$1" <<'SQL'
SELECT 'relation', relname, relkind, relowner::regrole, relrowsecurity, relacl, reloptions FROM pg_class WHERE relnamespace = 'app'::regnamespace ORDER BY relname;
SELECT 'column', attrelid::regclass, attname, atttypid::regtype, attnotnull, attacl FROM pg_attribute WHERE attrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'app'::regnamespace) AND NOT attisdropped ORDER BY attrelid::regclass::text, attnum;
SELECT 'constraint', conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'app'::regnamespace ORDER BY conname;
SELECT 'function', oid::regprocedure, proacl, md5(prosrc) FROM pg_proc WHERE pronamespace = 'app'::regnamespace ORDER BY oid::regprocedure::text;
SELECT 'trigger', tgname, pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal ORDER BY tgname;
SELECT 'policy', polname, pg_get_expr(polqual, polrelid) FROM pg_policy ORDER BY polname;
SELECT 'comment', objoid::regclass, description FROM pg_description WHERE objoid IN (SELECT oid FROM pg_class WHERE relnamespace = 'app'::regnamespace) ORDER BY 2, 3;
SELECT 'role', rolname FROM pg_roles WHERE rolname LIKE 'planted%' ORDER BY rolname;
SELECT 'row', * FROM app.tyre ORDER BY id;
SQL
}

mkdir "$work/whole" "$work/split"
cat >"$work/whole/000001_first.up.sql" <<'SQL'
CREATE SCHEMA app;
CREATE TABLE app.tyre (id int PRIMARY KEY, code text);
INSERT INTO app.tyre VALUES (1, 'A');
SQL
cat >"$work/planted.sql" <<'SQL'
CREATE ROLE planted;
ALTER TABLE app.tyre ADD COLUMN size text;
UPDATE app.tyre SET size = 'planted', code = 'B';
ALTER TABLE app.tyre ALTER COLUMN size SET NOT NULL;
CREATE TABLE app.planted (id int REFERENCES app.tyre);
CREATE INDEX planted_id ON app.planted (id);
CREATE FUNCTION app.planted() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
CREATE TRIGGER planted BEFORE INSERT ON app.tyre FOR EACH ROW EXECUTE FUNCTION app.planted();
ALTER TABLE app.tyre ENABLE ROW LEVEL SECURITY;
CREATE POLICY planted ON app.tyre USING (id > 0);
GRANT SELECT ON app.tyre TO planted;
COMMENT ON TABLE app.tyre IS 'planted';
SQL
cp "$work/whole/000001_first.up.sql" "$work/split/"
{ cat "$work/planted.sql"; echo "SELECT 1 / 0;"; } >"$work/whole/000002_second.up.sql"
{ cat "$work/planted.sql"; echo "COMMIT;"; echo "SELECT 1 / 0;"; } >"$work/split/000002_second.up.sql"

fails_at_its_end() {
  local folder=$1 db=$2 out
  sql -c "CREATE DATABASE $db" >/dev/null
  out=$(migrate "$folder" "$db" up 1) || fail "$db: the first file did not apply: $out"
  catalogue "$db" >"$work/$db.before"
  if out=$(migrate "$folder" "$db" up); then fail "$db: the file with a failing last statement applied"; fi
  [[ "$out" == *"division by zero"* ]] || fail "$db: the file failed for another reason: $out"
  [ "$(sql -d "$db" -c "SELECT version, dirty FROM schema_migrations")" = "2|t" ] || fail "$db: the version is not 2, dirty"
  catalogue "$db" >"$work/$db.after"
}

fails_at_its_end whole whole
diff "$work/whole.before" "$work/whole.after" >&2 || fail "a file that failed at its last statement left something"
ok "a file that fails at its last statement leaves the catalogue and the rows as they were"

cp "$work/planted.sql" "$work/whole/000002_second.up.sql"
out=$(migrate whole whole force 1) || fail "the version did not go back by one: $out"
out=$(migrate whole whole up) || fail "the corrected file did not apply: $out"
[ "$(sql -d whole -c "SELECT version, dirty FROM schema_migrations")" = "2|f" ] || fail "the corrected file did not leave version 2, clean"
ok "after the version goes back by one, the corrected file applies"

echo "SELECT 1 / 0;" >"$work/whole/000004_fourth.up.sql"
if out=$(migrate whole whole up); then fail "a gap: the failing file applied"; fi
echo "SELECT 1;" >"$work/whole/000004_fourth.up.sql"
out=$(migrate whole whole force 3) || fail "a gap: the version did not go to 3: $out"
if out=$(migrate whole whole up); then fail "up started from a number that has no file"; fi
[[ "$out" == *"no migration found for version 3"* ]] || fail "a gap: up failed for another reason: $out"
out=$(migrate whole whole force 2) || fail "a gap: the version did not go to 2: $out"
out=$(migrate whole whole up) || fail "a gap: the corrected file did not apply: $out"
ok "where numbers skip, up starts from the migration before the failed one, and not from one lower"

sql -d whole -c "DROP OWNED BY planted" -c "DROP ROLE planted" >/dev/null
fails_at_its_end split split
for kind in relation column constraint function trigger policy comment role row; do
  diff <(grep "^$kind|" "$work/split.before") <(grep "^$kind|" "$work/split.after") >/dev/null \
    && fail "the comparison cannot see a $kind that a COMMIT left behind"
done
ok "with a COMMIT before that statement, every kind of thing it compares is left behind"
