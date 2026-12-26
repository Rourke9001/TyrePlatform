# Sourced by the tests of the cloud session's scripts and make targets.

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
work=$(cd "$(mktemp -d)" && pwd)
trap 'rm -rf "$work"' EXIT
fails=0

pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1"; fails=$((fails + 1)); }
ok() {
  local status=$1 label=$2
  if [ "$status" -eq 0 ]; then pass "$label"; else fail "$label"; fi
}
finish() {
  if [ "$fails" -ne 0 ]; then
    echo "$fails $1 case(s) failed"
    exit 1
  fi
  echo "$1: all cases pass"
}

cleared=(-u MAKEFLAGS -u MFLAGS -u MAKELEVEL -u CLOUD -u CLAUDE_CODE_REMOTE
  -u PSQL_SUPER -u PSQL_APP -u MIGRATE -u PG_PORT -u PG_CONTAINER -u PG_DB
  -u TEST_DATABASE_URL -u TEST_ADMIN_DATABASE_URL -u TEST_JOB_DATABASE_URL)
names=(PSQL_SUPER PSQL_APP MIGRATE TEST_DATABASE_URL TEST_ADMIN_DATABASE_URL TEST_JOB_DATABASE_URL)

count_of() {
  local c=0 l
  while IFS= read -r l; do [[ "$l" == *"$2"* ]] && c=$((c + 1)); done <<<"$1"
  echo "$c"
}

resolves() { [ "$(PATH=$1; command -v "$2")" = "$3" ]; }

stub_go() {
  sg="$work/stub-go"
  mkdir -p "$sg" "$work/empty" "$work/goroot/bin" "$work/goroot-bare"
  cat >"$sg/go" <<EOF
#!$BASH
printf 'GOTOOLCHAIN=%s PWD=%s %s\n' "\${GOTOOLCHAIN-unset}" "\$PWD" "\$*" >>"$work/go.rec"
case "\$*" in
  'env GOVERSION')
    [ -z "\${STUB_GOVERSION_RC-}" ] || exit "\$STUB_GOVERSION_RC"
    printf '%s\n' "\${STUB_GOVERSION-}" ;;
  'env GOROOT') printf '%s\n' "\${STUB_GOROOT-}" ;;
esac
EOF
  chmod +x "$sg/go"
  printf '#!%s\nexit 0\n' "$BASH" >"$work/goroot/bin/gofmt"
  chmod +x "$work/goroot/bin/gofmt"
}
