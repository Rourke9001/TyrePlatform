#!/usr/bin/env bash
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
. "$here/test-helpers.sh"
entry="$here/../db/migrate-entry.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin"

cat >"$work/bin/migrate" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$STUB_DIR/calls"
if [ -n "${PGPASSWORD:-}" ]; then echo set >>"$STUB_DIR/pgpassword"; else echo unset >>"$STUB_DIR/pgpassword"; fi
case "${!#}" in
  up)
    echo "1/u init (12.3ms)"
    echo 'error: migration failed: duplicate key value violates unique constraint "person_pkey", Key (email)=(jane.probe@example.test) already exists.' >&2
    exit "${STUB_UP_EXIT:-0}" ;;
  version)
    printf '%s\n' "${STUB_VERSION:-74}" >&2
    exit "${STUB_VERSION_EXIT:-0}" ;;
  *) echo "unexpected migrate call: $*" >>"$STUB_DIR/bad-call"; exit 3 ;;
esac
EOF
chmod +x "$work/bin/migrate"
export STUB_DIR="$work" PATH="$work/bin:$PATH"
require_stubs_on_path "$work/bin" migrate

url='postgres://tyreadmin@db.example.test:5432/tyre?sslmode=require'
fails=0
out="" got=0

run() {
  rm -f "$work/calls" "$work/pgpassword" "$work/bad-call"
  out=$(PGPASSWORD=pw-probe-5150 sh "$entry" "$@" 2>&1); got=$?
}
fail() { local name=$1 problem=$2; echo "FAIL: $name ($problem): $out"; fails=$((fails + 1)); }
check() {
  local name=$1 want_exit=$2 want_out=${3-$out}
  if [ -s "$work/bad-call" ]; then fail "$name" "a call the entry must never make"; return 1; fi
  if [ "$got" -ne "$want_exit" ]; then fail "$name" "exit $got, wanted $want_exit"; return 1; fi
  if [ "$out" != "$want_out" ]; then fail "$name" "output differs"; return 1; fi
  return 0
}
ok() { echo "ok: $1"; }

run full "$url"
if check "full passes the output through" 0; then
  if [[ "$out" == *"1/u init"* && "$out" == *"jane.probe"* ]]; then ok "full passes the output through"
  else fail "full passes the output through" "a stub line is missing"; fi
fi

STUB_UP_EXIT=1 run full "$url"
if check "full fails with migrate's code" 1; then
  if [[ "$out" == *"jane.probe"* ]]; then ok "full fails with migrate's code"
  else fail "full fails with migrate's code" "the error line is missing"; fi
fi

STUB_UP_EXIT=1 STUB_VERSION='2 (dirty)' run quiet "$url"
check "quiet prints only its two lines on a failure" 1 $'migrate-entry: up exited 1\nmigrate-entry: version 2 (dirty)' \
  && ok "quiet prints only its two lines on a failure"

STUB_VERSION=74 run quiet "$url"
check "quiet on a success" 0 $'migrate-entry: up exited 0\nmigrate-entry: version 74' && ok "quiet on a success"

STUB_UP_EXIT=1 STUB_VERSION='error: Key (email)=(jane.probe@example.test)' STUB_VERSION_EXIT=1 run quiet "$url"
check "quiet never prints what version prints unless it is a version" 1 \
  $'migrate-entry: up exited 1\nmigrate-entry: version unreadable (migrate version exited 1)' \
  && ok "quiet never prints what version prints unless it is a version"

STUB_UP_EXIT=1 STUB_VERSION=$'74\nKey (email)=(jane.probe@example.test)' run quiet "$url"
check "quiet never passes a second line of version's output" 1 \
  $'migrate-entry: up exited 1\nmigrate-entry: version unreadable (migrate version exited 0)' \
  && ok "quiet never passes a second line of version's output"

STUB_VERSION_EXIT=1 STUB_VERSION='error: no connection' run quiet "$url"
check "quiet keeps up's code when version fails" 0 \
  $'migrate-entry: up exited 0\nmigrate-entry: version unreadable (migrate version exited 1)' \
  && ok "quiet keeps up's code when version fails"

name="migrate gets the path, the URL and up, and the password only from the environment"
run full "$url"
if check "$name" 0; then
  if [ "$(head -1 "$work/calls")" != "-path=/migrations -database $url up" ]; then fail "$name" "up's arguments were '$(head -1 "$work/calls")'"
  elif [ "$(cat "$work/pgpassword")" != set ]; then fail "$name" "PGPASSWORD did not reach migrate"
  elif grep -q pw-probe-5150 "$work/calls"; then fail "$name" "an argument carries the password"
  else ok "$name"; fi
fi

for c in "an unknown mode:loud" "no URL:quiet"; do
  name=${c%%:*}
  if [ "$name" = "no URL" ]; then run quiet; else run loud "$url"; fi
  if [ "$got" -ne 2 ]; then fail "$name" "exit $got, wanted 2"
  elif [ -e "$work/calls" ]; then fail "$name" "migrate ran"
  else ok "$name"; fi
done

[ "$fails" -eq 0 ] || { echo "$fails migrate-entry case(s) failed"; exit 1; }
echo "migrate-entry: all cases pass"
