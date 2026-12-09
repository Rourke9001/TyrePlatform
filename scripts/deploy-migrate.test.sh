#!/usr/bin/env bash
# Cases for scripts/deploy-migrate.sh (TYRE-434, ADR-0028; spec 5.5 of
# docs/superpowers/specs/2026-12-08-migrate-first-deploy-design.md). A stub
# az answers the job's start and its execution's status, and records every
# other call, a log read or a write among them, so a case that made one
# fails whatever its exit. The real az on the owner's machine is signed in,
# so no case runs until the stub is the az on PATH (docs/lessons.md,
# 2026-11-11).
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
script="$here/deploy-migrate.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin"

cat >"$work/bin/az" <<'EOF'
#!/usr/bin/env bash
args="$*"
T=${STUB_TARGET:-}
case "$args" in
  "containerapp job start -g rg-tyre-$T -n caj-migrate-$T --query name -o tsv")
    echo start >>"$STUB_DIR/calls"
    printf '%s\n' "$STUB_START"
    exit "${STUB_START_EXIT:-0}" ;;
  "containerapp job execution show -g rg-tyre-$T -n caj-migrate-$T --job-execution-name $STUB_EXEC --query properties.status -o tsv")
    echo show >>"$STUB_DIR/calls"
    k=$(grep -c '^show$' "$STUB_DIR/calls")
    mapfile -t statuses <<<"$STUB_STATUSES"
    i=$(( k <= ${#statuses[@]} ? k - 1 : ${#statuses[@]} - 1 ))
    s=${statuses[$i]}
    case "$s" in
      '!fail') echo "ERROR: stubbed failure" >&2; exit 1 ;;
      '!empty') exit 0 ;;
    esac
    printf '%s\n' "$s"
    exit 0 ;;
  *)
    printf '%s\n' "$args" >>"$STUB_DIR/bad-call"
    exit 3 ;;
esac
EOF
chmod +x "$work/bin/az"

export STUB_DIR="$work" PATH="$work/bin:$PATH"
[ "$(command -v az)" = "$work/bin/az" ] \
  || { echo "FAIL: az on PATH is '$(command -v az)', not the stub, so no case can run"; exit 1; }

export STUB_TARGET=staging STUB_EXEC=caj-migrate-staging-abc1234
export STUB_START=caj-migrate-staging-abc1234 STUB_START_EXIT=0 STUB_STATUSES=Succeeded
fails=0

count() { grep -c "^$1\$" "$work/calls" 2>/dev/null || true; }

# case_run NAME WANT_EXIT FRAGMENT...; CASE_SHOWS, when set, is the number of
# status reads the case must make.
case_run() {
  local name=$1 want=$2 got out errs starts shows bad=""
  shift 2
  rm -f "$work/calls" "$work/bad-call"
  out=$(MIGRATE_POLL_SECONDS=0 bash "$script" "$STUB_TARGET" 2 2>&1); got=$?
  errs=$(grep -c '^::error::' <<<"$out" || true)
  starts=$(count start) shows=$(count show)
  [ ! -s "$work/bad-call" ] || bad="a call the script must never make: $(tr '\n' ';' <"$work/bad-call")"
  if [ -n "$bad" ]; then
    echo "FAIL: $name ($bad)"; fails=$((fails + 1)); return
  fi
  if [ "$got" -ne "$want" ]; then
    echo "FAIL: $name (exit $got, wanted $want): $out"; fails=$((fails + 1)); return
  fi
  if [ "$starts" -ne 1 ]; then
    echo "FAIL: $name (started the job $starts times, wanted once)"; fails=$((fails + 1)); return
  fi
  if [ -n "${CASE_SHOWS:-}" ] && [ "$shows" -ne "$CASE_SHOWS" ]; then
    echo "FAIL: $name (read the status $shows times, wanted $CASE_SHOWS)"; fails=$((fails + 1)); return
  fi
  if [ "$want" -eq 0 ]; then
    if [ "$errs" -ne 0 ]; then
      echo "FAIL: $name (passed with an ::error:: line): $out"; fails=$((fails + 1)); return
    fi
  else
    if [ "$errs" -ne 1 ]; then
      echo "FAIL: $name ($errs ::error:: lines, wanted one): $out"; fails=$((fails + 1)); return
    fi
    local line frag
    line=$(grep '^::error::' <<<"$out")
    for frag in "$@"; do
      if [[ "$line" != *"$frag"* ]]; then
        echo "FAIL: $name (the ::error:: line lacks '$frag'): $line"; fails=$((fails + 1)); return
      fi
    done
  fi
  echo "ok: $name"
}

usage_case() { # name args...
  local name=$1 got
  shift
  rm -f "$work/calls" "$work/bad-call"
  MIGRATE_POLL_SECONDS=0 bash "$script" "$@" >/dev/null 2>&1; got=$?
  if [ "$got" -ne 2 ]; then
    echo "FAIL: $name (exit $got, wanted 2)"; fails=$((fails + 1))
  elif [ -e "$work/calls" ] || [ -e "$work/bad-call" ]; then
    echo "FAIL: $name (called az on a usage error)"; fails=$((fails + 1))
  else
    echo "ok: $name"
  fi
}

where=(log-tyre-staging "ContainerAppName_s == 'caj-migrate-staging'"
  "ContainerGroupName_s startswith 'caj-migrate-staging-abc1234-'" "When a migrate fails")

case_run "Succeeded passes" 0
STUB_STATUSES=$'Running\nProcessing\nSucceeded' CASE_SHOWS=3 \
  case_run "Running, then Processing, then Succeeded passes" 0
STUB_STATUSES=Failed CASE_SHOWS=1 \
  case_run "Failed fails at once" 1 "ended Failed" caj-migrate-staging-abc1234 "${where[@]}"
STUB_STATUSES=Stopped case_run "Stopped fails" 1 "ended Stopped" "${where[@]}"
STUB_STATUSES=Degraded case_run "Degraded fails" 1 "ended Degraded" "${where[@]}"
STUB_STATUSES=Cancelled CASE_SHOWS=1 \
  case_run "a status Azure does not document fails at once" 1 "does not know" "ended Cancelled" "${where[@]}"
STUB_STATUSES=$'Unknown\nSucceeded' CASE_SHOWS=2 \
  case_run "Unknown, then Succeeded passes" 0
STUB_STATUSES=$'Running\nUnknown\nRunning\nSucceeded' CASE_SHOWS=4 \
  case_run "Unknown between Running reads is read again" 0
STUB_STATUSES=Unknown \
  case_run "Unknown on every poll fails at the bound" 1 "is still Unknown after 2s" "may still be running" "${where[@]}"
STUB_STATUSES=$'Unknown\nFailed' CASE_SHOWS=2 \
  case_run "Unknown, then Failed fails" 1 "ended Failed" "${where[@]}"
STUB_STATUSES=Running \
  case_run "never terminal fails at the bound" 1 "is still Running after 2s" "may still be running" "${where[@]}"
STUB_START='' CASE_SHOWS=0 \
  case_run "a start that returns no name" 1 "no execution name" "may be running" log-tyre-staging "When a migrate fails"
STUB_START=caj-daily-staging-29944695 CASE_SHOWS=0 \
  case_run "a start naming another job's execution" 1 "no execution name" "may be running"
STUB_START=$'caj-migrate-staging-abc1234\ncaj-migrate-staging-def5678' CASE_SHOWS=0 \
  case_run "a two-line start answer" 1 "no execution name" "may be running"
STUB_START_EXIT=1 CASE_SHOWS=0 \
  case_run "a failed start is refused, not retried" 1 "cannot start caj-migrate-staging" "When a migrate fails"
STUB_STATUSES=$'!fail\nSucceeded' CASE_SHOWS=2 \
  case_run "an az failure while polling is read again" 0
STUB_STATUSES='!fail' \
  case_run "az failing on every poll fails at the bound" 1 "is still unread after 2s" "may still be running" "${where[@]}"
STUB_STATUSES=$'!empty\nSucceeded' CASE_SHOWS=2 \
  case_run "an empty status is read again" 0
STUB_START=$'caj-migrate-staging-abc1234\r' STUB_STATUSES=$'Succeeded\r' \
  case_run "answers ending in CR are read" 0
STUB_TARGET=prod STUB_EXEC=caj-migrate-prod-x9y8z7 STUB_START=caj-migrate-prod-x9y8z7 \
  case_run "production runs its own job" 0
STUB_TARGET=prod STUB_EXEC=caj-migrate-prod-x9y8z7 STUB_START=caj-migrate-prod-x9y8z7 STUB_STATUSES=Failed \
  case_run "production's failure names its own workspace" 1 "ended Failed" log-tyre-prod \
  "ContainerAppName_s == 'caj-migrate-prod'" "ContainerGroupName_s startswith 'caj-migrate-prod-x9y8z7-'"
usage_case "no target"
usage_case "an unknown target" production
usage_case "a bound that is not a whole number" staging 2s

# The trap itself: a stub that let these through would make every case above
# blind to a log read or a write.
rm -f "$work/bad-call"
az containerapp job logs show -g rg-tyre-staging -n caj-migrate-staging >/dev/null 2>&1
az monitor log-analytics query -w x --analytics-query y >/dev/null 2>&1
az containerapp update -g rg-tyre-staging -n ca-api-staging >/dev/null 2>&1
az deployment group create -g rg-tyre-staging -n x >/dev/null 2>&1
mapfile -t trapped <"$work/bad-call"
if [ "${#trapped[@]}" -eq 4 ]; then
  echo "ok: the stub records a log read, a log query and two writes"
else
  echo "FAIL: the stub recorded ${#trapped[@]} of the 4 calls it must refuse"; fails=$((fails + 1))
fi

[ "$fails" -eq 0 ] || { echo "$fails deploy-migrate case(s) failed"; exit 1; }
echo "deploy-migrate: all cases pass"
