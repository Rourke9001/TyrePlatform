#!/usr/bin/env bash
# Regression cases for scripts/deploy-gate.sh (TYRE-79, spec section 2):
# stub az and curl on PATH, passing controls, and every failure the spec
# names must exit non-zero. The stubs refuse calls the gate should never
# make, so a gate that polled the wrong revision or route fails here too.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
gate="$here/deploy-gate.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin"

# az answers in its real -o tsv shape: one value per line. An empty state
# file stands for a revision that does not exist yet: az fails.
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
# A call counter lets a case answer differently from the second call on; a
# non-empty body is written to -o, an empty one leaves -o untouched.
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
chmod +x "$work/bin/az" "$work/bin/curl"

export STUB_DIR="$work" PATH="$work/bin:$PATH" GATE_POLL_SECONDS=0
# The real az on the owner's machine is signed in, so no case runs until
# both stubs are the ones on PATH (docs/lessons.md, 2026-11-11).
for c in az curl; do
  [ "$(command -v "$c")" = "$work/bin/$c" ] \
    || { echo "FAIL: $c on PATH is '$(command -v "$c")', not the stub, so no case can run"; exit 1; }
done
sha=0123456789abcdef0123456789abcdef01234567
rev=ca-api-staging--c7-1-0123456
fails=0

case_run() { # name want-exit state(3 lines, or empty) code body [curl-exit [later-code later-exit [later-body]]]
  rm -f "$work/calls" "$work/code2" "$work/exit2" "$work/body2"
  if [ -n "$3" ]; then printf '%s\n' "$3" >"$work/state"; else : >"$work/state"; fi
  printf '%s' "$4" >"$work/code"
  printf '%s' "$5" >"$work/body"
  printf '%s' "${6:-0}" >"$work/exit"
  if [ -n "${7:-}" ]; then printf '%s' "$7" >"$work/code2"; printf '%s' "${8:-0}" >"$work/exit2"; printf '%s' "${9:-}" >"$work/body2"; fi
  # GATE_CASE_MODE is the mode argument, GATE_CASE_TEXT a fragment the
  # output must hold, so a set -u abort, which also exits 1, cannot pass as
  # a refusal. The settle is 0 unless a case names it, so a premature
  # verdict cannot hide behind it.
  out=$(GATE_SETTLE_SECONDS=${GATE_CASE_SETTLE:-0} \
    bash "$gate" rg-tyre-staging ca-api-staging c7-1-0123456 "$sha" "${GATE_CASE_MODE:-deploy}" 2 2>&1)
  got=$?
  if [ "$got" -ne "$2" ]; then
    echo "FAIL: $1 (exit $got, wanted $2): $out"; fails=$((fails + 1))
  elif [ -n "${GATE_CASE_TEXT:-}" ] && [[ "$out" != *"$GATE_CASE_TEXT"* ]]; then
    echo "FAIL: $1 (no '$GATE_CASE_TEXT' in the output): $out"; fails=$((fails + 1))
  else
    echo "ok: $1"
  fi
}

ok=$'Provisioned\nRunning\n100'
schema='"schemaVersion":74,"schemaDirty":false,"schemaHead":74'
ok_body="{\"status\":\"ready\",\"sha\":\"$sha\",\"revision\":\"$rev\",$schema}"
case_run "control: running, 100, right sha and revision" 0 "$ok" 200 "$ok_body"
case_run "spaced json still parses" 0 "$ok" 200 "{\"status\": \"ready\", \"sha\": \"$sha\", \"revision\": \"$rev\", \"schemaVersion\": 74, \"schemaDirty\": false, \"schemaHead\": 74}"
case_run "activating state passes once the new revision answers" 0 $'Provisioned\nActivating\n100' 200 "$ok_body"
case_run "degraded is not a failure" 0 $'Provisioned\nDegraded\n100' 200 "$ok_body"
case_run "provisioning failed stops at once" 1 $'Failed\nProcessing\n100' 200 "$ok_body"
case_run "running state failed stops at once" 1 $'Provisioned\nFailed\n100' 200 "$ok_body"
case_run "activation failed stops at once" 1 $'Provisioned\nActivationFailed\n100' 200 "$ok_body"
case_run "never takes traffic (timeout)" 1 $'Provisioned\nRunning\n0' 200 "$ok_body"
case_run "degraded and unready rides to the timeout" 1 $'Provisioned\nDegraded\n0' 503 "{\"status\":\"unready\",\"sha\":\"$sha\",\"revision\":\"$rev\"}"
case_run "revision never appears" 1 "" 200 "$ok_body"
case_run "old image: /readyz 404" 1 "$ok" 404 "{\"error\":\"not_found\"}"
case_run "wrong sha serving" 1 "$ok" 200 "{\"status\":\"ready\",\"sha\":\"ffffffffffffffffffffffffffffffffffffffff\",\"revision\":\"$rev\"}"
case_run "old revision serving the same sha" 1 "$ok" 200 "{\"status\":\"ready\",\"sha\":\"$sha\",\"revision\":\"ca-api-staging--c6-1-0123456\"}"
case_run "unready" 1 "$ok" 503 "{\"status\":\"unready\",\"sha\":\"$sha\",\"revision\":\"$rev\"}"
case_run "curl fails (timeout, 000)" 1 "$ok" 000 "" 28
case_run "a body-less 200 after an unready answer does not pass" 1 "$ok" 503 "{\"status\":\"unready\",\"sha\":\"$sha\",\"revision\":\"$rev\"}" 0 200 18
case_run "a clean body-less 200 after an unready answer does not pass" 1 "$ok" 503 "{\"status\":\"unready\",\"sha\":\"$sha\",\"revision\":\"$rev\"}" 0 200 0
case_run "a 200 with the right body but a failed transfer does not pass" 1 "$ok" 200 "$ok_body" 18
case_run "cold start: unready, then the right answer passes" 0 "$ok" 503 "{\"status\":\"unready\",\"sha\":\"$sha\",\"revision\":\"$rev\"}" 0 200 0 "$ok_body"
case_run "cold start: no answer (000), then the right answer passes" 0 "$ok" 000 "" 28 200 0 "$ok_body"


# The schema (TYRE-434, spec 5.7). new_body is the new revision's answer;
# old_body is the old revision's, which answers through the same FQDN until
# the new one is ready and is never a verdict.
new_body() { printf '{"status":"ready","sha":"%s","revision":"%s","schemaVersion":%s,"schemaDirty":%s,"schemaHead":%s}' "$sha" "$rev" "$1" "$2" "$3"; }
old_body() { printf '{"status":"ready","sha":"%s","revision":"%s","schemaVersion":%s,"schemaDirty":%s,"schemaHead":%s}' ffffffffffffffffffffffffffffffffffffffff ca-api-staging--c6-1-0123456 "$1" "$2" "$3"; }
no_fields="{\"status\":\"ready\",\"sha\":\"$sha\",\"revision\":\"$rev\"}"

case_run "at head and clean passes" 0 "$ok" 200 "$(new_body 74 false 74)"
GATE_CASE_TEXT="at 73 (dirty false) and the image's head is 74" \
  case_run "behind fails at once with both numbers" 1 "$ok" 200 "$(new_body 73 false 74)"
GATE_CASE_TEXT="(dirty true)" case_run "dirty at head fails" 1 "$ok" 200 "$(new_body 74 true 74)"
GATE_CASE_TEXT="at 75 (dirty false) and the image's head is 74" \
  case_run "a database ahead fails a normal deploy" 1 "$ok" 200 "$(new_body 75 false 74)"
GATE_CASE_TEXT="schemaVersion=null" \
  case_run "a null schemaVersion rides to the timeout" 1 "$ok" 200 "$(new_body null false 74)"
GATE_CASE_TEXT="schemaVersion=none" \
  case_run "no schema fields fails a normal deploy" 1 "$ok" 200 "$no_fields"
case_run "a null schemaVersion, then the head, passes" 0 "$ok" 200 "$(new_body null false 74)" 0 200 0 "$(new_body 74 false 74)"
GATE_CASE_SETTLE=5 \
  case_run "behind, then at head, passes" 0 "$ok" 200 "$(new_body 73 false 74)" 0 200 0 "$(new_body 74 false 74)"
case_run "the old revision reports the database ahead, then the new revision at head passes" 0 \
  "$ok" 200 "$(old_body 75 false 74)" 0 200 0 "$(new_body 75 false 75)"
GATE_CASE_TEXT="before the timeout" \
  case_run "an old revision's dirty answer alone rides to the timeout" 1 "$ok" 200 "$(old_body 75 true 75)"
GATE_CASE_TEXT="before the timeout" \
  case_run "an old revision's behind answer alone rides to the timeout" 1 "$ok" 200 "$(old_body 73 false 74)"
GATE_CASE_SETTLE=1 GATE_CASE_TEXT="at 73 (dirty false)" \
  case_run "behind on every answer fails once the settle has passed" 1 "$ok" 200 "$(new_body 73 false 74)"

export GATE_CASE_MODE=rollback
case_run "rollback: the database ahead passes" 0 "$ok" 200 "$(new_body 75 false 74)"
case_run "rollback: at head passes" 0 "$ok" 200 "$(new_body 74 false 74)"
GATE_CASE_TEXT="predates TYRE-434" \
  case_run "rollback: no schema fields passes with a notice" 0 "$ok" 200 "$no_fields"
GATE_CASE_TEXT="(dirty true)" case_run "rollback: dirty fails" 1 "$ok" 200 "$(new_body 75 true 74)"
GATE_CASE_TEXT="at 73 (dirty false) and the image's head is 74" \
  case_run "rollback: behind fails" 1 "$ok" 200 "$(new_body 73 false 74)"
case_run "rollback: the old revision's dirty answer, then the new revision, passes" 0 \
  "$ok" 200 "$(old_body 75 true 75)" 0 200 0 "$(new_body 75 false 73)"
unset GATE_CASE_MODE

usage_case() { # name mode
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
