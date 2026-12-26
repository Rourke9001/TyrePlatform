#!/usr/bin/env bash
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export STUB_DIR="$work"

cat >"$work/psql" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$@" >"$STUB_DIR/args"
cat >"$STUB_DIR/stdin"
exit "${STUB_EXIT:-0}"
STUB
chmod +x "$work/psql"
printf 'one\n\n"two"\n' >"$work/file.csv"

tenant=00000000-0000-4000-8000-000000000001
fails=0
expect() {
  if [ "$2" -eq 0 ]; then echo "ok: $1"; else
    echo "FAIL: $1 (exit $got): $out"
    sed 's/^/  sent: /' "$work/args" 2>/dev/null
    fails=$((fails + 1))
  fi
}
finish() {
  got=$?
  sent=$(cat "$work/args" 2>/dev/null)
}
load() {
  rm -f "$work/args" "$work/stdin"
  out=$(bash "$here/load-tenant-file.sh" "make a-load T=<tenant uuid>" "$1" "$2" "SELECT show_it" "SELECT commit_it" "$work/psql" -d "a name" 2>&1)
  finish
}
sends() { [[ "$sent" == *"$1"* ]]; }
refused() { [ "$got" -eq 2 ] && [ ! -e "$work/args" ] && [[ "$out" == *"usage: make a-load T=<tenant uuid>"* ]]; }

unset COMMIT
for bad in "" abc "$tenant'; DROP TABLE x; --" "$tenant"$'\n'"$tenant"; do
  load "$bad" "$work/file.csv"
  expect "a tenant that is no uuid is refused before psql runs: ${bad:0:12}" "$(refused; echo $?)"
done
load "$tenant" "$work/absent.csv"
expect "a file that is not there is refused before psql runs" "$(refused && [[ "$out" == *"no file at $work/absent.csv"* ]]; echo $?)"

load "$tenant" "$work/file.csv"
expect "a dry run shows the file, says so, and sends no commit statement" \
  "$([ "$got" -eq 0 ] && sends "SELECT show_it" && sends "nothing was written" && ! sends commit_it; echo $?)"
expect "it selects the tenant, in one transaction that stops at an error" \
  "$(sends "set_config('app.tenant_id', '$tenant', true)" && sends $'\n-1\n' && sends "ON_ERROR_STOP=1"; echo $?)"
expect "psql gets the file as it is, and its own arguments whole" \
  "$(cmp -s "$work/file.csv" "$work/stdin" && [[ "$sent" == $'-d\na name\n'* ]]; echo $?)"
COMMIT=0 load "$tenant" "$work/file.csv"
expect "COMMIT=0 is a dry run" "$([ "$got" -eq 0 ] && sends "nothing was written" && ! sends commit_it; echo $?)"
COMMIT=1 load "$tenant" "$work/file.csv"
expect "COMMIT=1 shows the file and then sends the commit statement" \
  "$([ "$got" -eq 0 ] && [[ "$sent" == *"SELECT show_it"*"SELECT commit_it"* ]] && ! sends "nothing was written"; echo $?)"
STUB_EXIT=3 load "$tenant" "$work/file.csv"
expect "a psql that fails fails the load" "$([ "$got" -eq 3 ]; echo $?)"

by_make() {
  rm -f "$work/args"
  out=$(make -s -C "$here/.." -o db-up "$@" PSQL_APP="$work/psql" T="$tenant" F="$work/file.csv" 2>&1)
  finish
}
by_make provision-catalogue
expect "make provision-catalogue loads, since it has no dry run" \
  "$([ "$got" -eq 0 ] && sends app.provision_catalogue && ! sends "nothing was written"; echo $?)"
by_make import-odometer
expect "make import-odometer previews and does not commit" \
  "$([ "$got" -eq 0 ] && sends app.odometer_import_preview && ! sends app.odometer_import_commit; echo $?)"
by_make import-odometer COMMIT=1
expect "make import-odometer COMMIT=1 commits" "$([ "$got" -eq 0 ] && sends app.odometer_import_commit; echo $?)"

[ "$fails" -eq 0 ] || { echo "$fails load-tenant-file case(s) failed"; exit 1; }
echo "load-tenant-file: all cases pass"
