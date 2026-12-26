#!/usr/bin/env bash
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
. "$here/test-helpers.sh"
gate="$here/deploy-gate.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin"

cat >"$work/bin/az" <<'EOF'
#!/usr/bin/env bash
args="$*"
case "$args" in
  *"revision show"*)
    [[ "$args" == *"--revision ca-api-staging--c7-1-0123456 "* || "$args" == *"--revision ca-api-staging--c7-1-0123456" ]] \
      || { echo "revision show for the wrong revision: $args" >&2; exit 3; }
    [ -s "$STUB_DIR/state" ] || { echo "ERROR: revision not found" >&2; exit 1; }
    cat "$STUB_DIR/state" ;;
  *"containerapp show"*) echo "ca-api-staging.example.test" ;;
  *) echo "unexpected az call: $args" >&2; exit 2 ;;
esac
EOF
cat >"$work/bin/curl" <<'EOF'
#!/usr/bin/env bash
[[ " $* " == *" --max-time "* ]] || { echo "curl without --max-time" >&2; exit 3; }
out="" url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out=$2; shift 2 ;;
    --max-time|-w) shift 2 ;;
    https://*) url=$1; shift ;;
    *) shift ;;
  esac
done
[ "$url" = "https://ca-api-staging.example.test/readyz" ] || { echo "curl to the wrong URL: $url" >&2; exit 3; }
n=$(( $(cat "$STUB_DIR/calls" 2>/dev/null || echo 0) + 1 ))
echo "$n" >"$STUB_DIR/calls"
if [ "$n" -ge 2 ] && [ -e "$STUB_DIR/code2" ]; then
  [ ! -s "$STUB_DIR/body2" ] || cat "$STUB_DIR/body2" >"$out"
  cat "$STUB_DIR/code2"
  exit "$(cat "$STUB_DIR/exit2")"
fi
[ ! -s "$STUB_DIR/body" ] || cat "$STUB_DIR/body" >"$out"
cat "$STUB_DIR/code"
exit "$(cat "$STUB_DIR/exit")"
EOF
# The gate's clock is the number of answers it has had, so the timeout never
# depends on how fast this machine starts programs.
cat >"$work/bin/date" <<'EOF'
#!/usr/bin/env bash
[ "$*" = +%s ] || { echo "unexpected date call: $*" >&2; exit 2; }
cat "$STUB_DIR/calls" 2>/dev/null || echo 0
EOF
chmod +x "$work/bin/az" "$work/bin/curl" "$work/bin/date"

export STUB_DIR="$work" PATH="$work/bin:$PATH" GATE_POLL_SECONDS=0
require_stubs_on_path "$work/bin" az curl date
sha=0123456789abcdef0123456789abcdef01234567
rev=ca-api-staging--c7-1-0123456
fails=0

first_answer() {
  local state=$1 code=$2 body=$3 curl_exit=${4:-0}
  rm -f "$work/calls" "$work/code2" "$work/exit2" "$work/body2"
  printf '%s' "${state:+$state$'\n'}" >"$work/state"
  printf '%s' "$code" >"$work/code"
  printf '%s' "$body" >"$work/body"
  printf '%s' "$curl_exit" >"$work/exit"
}

later_answer() {
  local code=$1 body=$2 curl_exit=${3:-0}
  printf '%s' "$code" >"$work/code2"
  printf '%s' "$body" >"$work/body2"
  printf '%s' "$curl_exit" >"$work/exit2"
}

case_run() {
  local name=$1 want=$2 text=${3:-}
  if [ "$want" -ne 0 ] && [ -z "$text" ]; then
    echo "FAIL: $name (the case names no text, so a crash would pass as the refusal)"; fails=$((fails + 1))
    return
  fi
  out=$(GATE_READYZ_CACHE_SECONDS=${GATE_CASE_CACHE_SECONDS:-0} \
    bash "$gate" rg-tyre-staging ca-api-staging c7-1-0123456 "$sha" "${GATE_CASE_MODE:-deploy}" 2 2>&1)
  got=$?
  if [ "$got" -ne "$want" ]; then
    echo "FAIL: $name (exit $got, wanted $want): $out"; fails=$((fails + 1))
  elif [ -n "$text" ] && [[ "$out" != *"$text"* ]]; then
    echo "FAIL: $name (no '$text' in the output): $out"; fails=$((fails + 1))
  else
    echo "ok: $name"
  fi
}

ok=$'Provisioned\nRunning\n100'
other_sha=ffffffffffffffffffffffffffffffffffffffff
old_rev=ca-api-staging--c6-1-0123456
new_body() { printf '{"status":"ready","sha":"%s","revision":"%s","schemaVersion":%s,"schemaDirty":%s,"schemaHead":%s}' "$sha" "$rev" "$1" "$2" "$3"; }
old_body() { printf '{"status":"ready","sha":"%s","revision":"%s","schemaVersion":%s,"schemaDirty":%s,"schemaHead":%s}' "$other_sha" "$old_rev" "$1" "$2" "$3"; }
ok_body=$(new_body 74 false 74)
unready="{\"status\":\"unready\",\"sha\":\"$sha\",\"revision\":\"$rev\"}"
no_fields="{\"status\":\"ready\",\"sha\":\"$sha\",\"revision\":\"$rev\"}"

first_answer "$ok" 200 "$ok_body"
case_run "control: running, 100, right sha and revision" 0
first_answer "$ok" 200 "{\"status\": \"ready\", \"sha\": \"$sha\", \"revision\": \"$rev\", \"schemaVersion\": 74, \"schemaDirty\": false, \"schemaHead\": 74}"
case_run "spaced json still parses" 0
first_answer $'Provisioned\nActivating\n100' 200 "$ok_body"
case_run "activating state passes once the new revision answers" 0
first_answer $'Provisioned\nDegraded\n100' 200 "$ok_body"
case_run "degraded is not a failure" 0
first_answer $'Failed\nProcessing\n100' 200 "$ok_body"
case_run "provisioning failed stops at once" 1 "$rev failed: provisioning=Failed running=Processing"
first_answer $'Provisioned\nFailed\n100' 200 "$ok_body"
case_run "running state failed stops at once" 1 "$rev failed: provisioning=Provisioned running=Failed"
first_answer $'Provisioned\nActivationFailed\n100' 200 "$ok_body"
case_run "activation failed stops at once" 1 "$rev failed: provisioning=Provisioned running=ActivationFailed"
first_answer $'Provisioned\nRunning\n0' 200 "$ok_body"
case_run "never takes traffic (timeout)" 1 "traffic=0; /readyz status=200 sha=$sha"
first_answer $'Provisioned\nDegraded\n0' 503 "$unready"
case_run "degraded and unready rides to the timeout" 1 "running=Degraded traffic=0; /readyz status=503"
first_answer "" 200 "$ok_body"
case_run "revision never appears" 1 "provisioning=none running=none traffic=none"
first_answer "$ok" 404 '{"error":"not_found"}'
case_run "old image: /readyz 404" 1 "/readyz status=404 sha=none"
first_answer "$ok" 200 "{\"status\":\"ready\",\"sha\":\"$other_sha\",\"revision\":\"$rev\"}"
case_run "wrong sha serving" 1 "/readyz status=200 sha=$other_sha"
first_answer "$ok" 200 "{\"status\":\"ready\",\"sha\":\"$sha\",\"revision\":\"$old_rev\"}"
case_run "old revision serving the same sha" 1 "sha=$sha revision=$old_rev"
first_answer "$ok" 503 "$unready"
case_run "unready" 1 "/readyz status=503 sha=$sha"
first_answer "$ok" 200 "serving $ok_body"
case_run "a body that is not JSON does not pass" 1 "/readyz status=200 sha=none"
first_answer "$ok" 200 "$ok_body}"
case_run "a body with more after its JSON does not pass" 1 "/readyz status=200 sha=none"
first_answer "$ok" 000 "" 28
case_run "curl fails (timeout, 000)" 1 "/readyz status=000 sha=none"
first_answer "$ok" 503 "$unready"; later_answer 200 "" 18
case_run "a body-less 200 after an unready answer does not pass" 1 "/readyz status=000 sha=none"
first_answer "$ok" 503 "$unready"; later_answer 200 ""
case_run "a clean body-less 200 after an unready answer does not pass" 1 "/readyz status=200 sha=none"
first_answer "$ok" 200 "$ok_body" 18
case_run "a 200 with the right body but a failed transfer does not pass" 1 "/readyz status=000 sha=$sha"
first_answer "$ok" 503 "$unready"; later_answer 200 "$ok_body"
case_run "cold start: unready, then the right answer passes" 0
first_answer "$ok" 000 "" 28; later_answer 200 "$ok_body"
case_run "cold start: no answer (000), then the right answer passes" 0

first_answer "$ok" 200 "$(new_body 73 false 74)"
case_run "behind fails at once with both numbers" 1 "at 73 (dirty false) and the image's head is 74"
first_answer "$ok" 200 "$(new_body 74 true 74)"
case_run "dirty at head fails" 1 "(dirty true)"
first_answer "$ok" 200 "$(new_body 75 false 74)"
case_run "a database ahead fails a normal deploy" 1 "at 75 (dirty false) and the image's head is 74"
first_answer "$ok" 200 "$(new_body null false 74)"
case_run "a null schemaVersion rides to the timeout" 1 "schemaVersion=null"
first_answer "$ok" 200 "$no_fields"
case_run "no schema fields fails a normal deploy" 1 "schemaVersion=none"
first_answer "$ok" 200 "$(new_body null false 74)"; later_answer 200 "$ok_body"
case_run "a null schemaVersion, then the head, passes" 0
first_answer "$ok" 200 "$(new_body 73 false 74)"; later_answer 200 "$ok_body"
GATE_CASE_CACHE_SECONDS=20 case_run "behind, then at head, passes" 0
first_answer "$ok" 200 "$(old_body 75 false 74)"; later_answer 200 "$(new_body 75 false 75)"
case_run "the old revision reports the database ahead, then the new revision at head passes" 0
first_answer "$ok" 200 "$(old_body 75 true 75)"
case_run "an old revision's dirty answer alone rides to the timeout" 1 "before the timeout"
first_answer "$ok" 200 "$(old_body 73 false 74)"
case_run "an old revision's behind answer alone rides to the timeout" 1 "before the timeout"
first_answer "$ok" 200 "$(new_body 73 false 74)"
GATE_CASE_CACHE_SECONDS=1 case_run "behind on every answer fails once /readyz has had time to read again" 1 "at 73 (dirty false)"

export GATE_CASE_MODE=rollback
first_answer "$ok" 200 "$(new_body 75 false 74)"
case_run "rollback: the database ahead passes" 0
first_answer "$ok" 200 "$ok_body"
case_run "rollback: at head passes" 0
first_answer "$ok" 200 "$no_fields"
case_run "rollback: no schema fields passes with a notice" 0 "its image is older than those fields"
first_answer "$ok" 200 "$(new_body 75 true 74)"
case_run "rollback: dirty fails" 1 "(dirty true)"
first_answer "$ok" 200 "$(new_body 73 false 74)"
case_run "rollback: behind fails" 1 "at 73 (dirty false) and the image's head is 74"
first_answer "$ok" 200 "$(old_body 75 true 75)"; later_answer 200 "$(new_body 75 false 73)"
case_run "rollback: the old revision's dirty answer, then the new revision, passes" 0
unset GATE_CASE_MODE

usage_case() {
  local got
  printf '%s\n' "$ok" >"$work/state"
  bash "$gate" rg-tyre-staging ca-api-staging c7-1-0123456 "$sha" ${2:+"$2"} >/dev/null 2>&1
  got=$?
  if [ "$got" -ne 2 ]; then
    echo "FAIL: $1 (exit $got, wanted 2)"; fails=$((fails + 1))
  else
    echo "ok: $1"
  fi
}
usage_case "an unknown mode is usage" promote
usage_case "a missing mode is usage" ""

[ "$fails" -eq 0 ] || { echo "$fails deploy-gate case(s) failed"; exit 1; }
echo "deploy-gate: all cases pass"
