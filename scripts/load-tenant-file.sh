#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 6 ]; then
  echo "usage: [COMMIT=1] bash scripts/load-tenant-file.sh USAGE TENANT FILE SHOW_SQL COMMIT_SQL PSQL..." >&2
  exit 2
fi
usage=$1 tenant=$2 file=$3 show=$4 commit=$5
shift 5

refuse() {
  [ -z "${1:-}" ] || echo "$1" >&2
  echo "usage: $usage" >&2
  exit 2
}
# psql does not substitute variables inside -c, so the tenant goes into the SQL as text.
[[ "$tenant" =~ ^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$ ]] || refuse
[ -f "$file" ] || refuse "no file at $file"

statements=(
  -c "CREATE TEMP TABLE file_line (n bigint GENERATED ALWAYS AS IDENTITY, line text)"
  -c "\copy file_line (line) FROM pstdin WITH (FORMAT csv, QUOTE E'\x01', DELIMITER E'\x02')"
  -c "CREATE TEMP VIEW file_text AS SELECT COALESCE(string_agg(COALESCE(line, ''), E'\n' ORDER BY n), '') AS doc FROM file_line"
  -c "SELECT set_config('app.tenant_id', '$tenant', true) AS tenant"
  -c "SELECT name AS fleet FROM app.tenant WHERE id = app.current_tenant_id()"
)
[ -z "$show" ] || statements+=(-c "$show")
if [ "${COMMIT:-}" = 1 ]; then
  statements+=(-c "$commit")
else
  statements+=(-c "SELECT 'nothing was written: this was a dry run, and COMMIT=1 loads the file' AS dry_run")
fi
"$@" -v ON_ERROR_STOP=1 -q -1 "${statements[@]}" <"$file"
