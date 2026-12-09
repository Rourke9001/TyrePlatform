#!/usr/bin/env bash
# The deploy gate for both environments (TYRE-79); production reuses it
# unchanged (TYRE-411). Green only when a replica of the revision this
# deploy created answers /readyz with the expected commit and its own
# revision name; /healthz answering through the FQDN proves neither,
# because the old revision keeps traffic when a new one fails, and a
# traffic weight of 100 does not prove a replica serves (TYRE-79).
# That answer must also report the database at the image's migration head
# and clean, or in a rollback at or above it and clean (TYRE-434, ADR-0028,
# spec 5.7 of docs/superpowers/specs/2026-12-08-migrate-first-deploy-design.md).
#
# usage: deploy-gate.sh RESOURCE_GROUP APP REVISION_SUFFIX EXPECTED_SHA MODE [TIMEOUT_SECONDS]
#   MODE is deploy or rollback.
set -euo pipefail
usage() { echo "usage: $0 RESOURCE_GROUP APP REVISION_SUFFIX EXPECTED_SHA deploy|rollback [TIMEOUT_SECONDS]" >&2; exit 2; }
[ "$#" -ge 5 ] && [ "$#" -le 6 ] || usage
rg=$1 app=$2 suffix=$3 want=$4 mode=$5 timeout=${6:-600}
case "$mode" in deploy | rollback) ;; *) usage ;; esac
[[ "$timeout" =~ ^[0-9]+$ ]] || usage
poll=${GATE_POLL_SECONDS:-10}
# One readyFor window (api/internal/httpapi/readyz.go, TYRE-405): a wrong
# schema that outlasts it is no stale flight, and waiting cannot fix it.
settle=${GATE_SETTLE_SECONDS:-5}
deadline=$(( $(date +%s) + timeout ))
rev="$app--$suffix"

expired() { [ "$(date +%s)" -ge "$deadline" ]; }

fqdn=$(az containerapp show -g "$rg" -n "$app" --query properties.configuration.ingress.fqdn -o tsv)
body=$(mktemp)
trap 'rm -f "$body"' EXIT

# One loop: under staging's minReplicas 0 only a request wakes a replica, so
# /readyz is polled on every pass. Only a Failed state stops early; Degraded and
# Unhealthy are normal during a cold start and ride to the timeout.
prov="" run="" weight="" code="" got_sha="" got_rev=""
sv="" sd="" sh="" fields="" first_wrong=""

# A schema field's value: a number, true, false or null; empty when absent.
field() { sed -n "s/.*\"$1\"[[:space:]]*:[[:space:]]*\([0-9a-z]*\).*/\1/p" "$body"; }
while :; do
  # -o tsv prints one value per line; join them for read. A revision that
  # does not exist yet makes az fail, which leaves the fields empty.
  state=$(az containerapp revision show -g "$rg" -n "$app" --revision "$rev" \
            --query "[properties.provisioningState, properties.runningState, properties.trafficWeight]" \
            -o tsv 2>/dev/null | tr '\n' '\t' || true)
  IFS=$'\t' read -r prov run weight _ <<<"$state" || true
  case "$prov $run" in
    *Failed*) echo "::error::$rev failed: provisioning=$prov running=$run"; exit 1 ;;
  esac
  # A failed transfer is no answer, and a body from an earlier pass must not
  # be read as this one's (TYRE-79).
  : >"$body"
  code=$(curl -s --max-time 30 -o "$body" -w '%{http_code}' "https://$fqdn/readyz") || code=000
  got_sha=$(sed -n 's/.*"sha"[[:space:]]*:[[:space:]]*"\([0-9a-zA-Z]*\)".*/\1/p' "$body")
  got_rev=$(sed -n 's/.*"revision"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$body")
  sv=$(field schemaVersion) sd=$(field schemaDirty) sh=$(field schemaHead)
  fields=no
  if grep -qE '"schema(Version|Dirty|Head)"' "$body"; then fields=yes; fi
  # The schema is judged only on the new revision's answer. Until it is
  # ready the old revision answers through the same FQDN (docs/lessons.md,
  # 2026-10-11), and after the job it truthfully reports a database ahead of
  # its own head, so its answer is never a verdict and clears a sighting.
  schema_ok=no notice=""
  if [ "$code" = "200" ] && [ "$got_sha" = "$want" ] && [ "$got_rev" = "$rev" ]; then
    if [ "$fields" = no ] && [ "$mode" = rollback ]; then
      schema_ok=yes
      notice="::notice::$rev reports no schema fields: its image predates TYRE-434, so the rollback floor is the owner's to hold (runbook, Roll back)"
      first_wrong=""
    elif [[ "$sv" =~ ^[0-9]+$ ]] && [[ "$sh" =~ ^[0-9]+$ ]] && { [ "$sd" = true ] || [ "$sd" = false ]; }; then
      if [ "$mode" = deploy ]; then
        need="the two equal and clean"
        if [ "$sv" -eq "$sh" ] && [ "$sd" = false ]; then schema_ok=yes; fi
      else
        need="the database at or above the head and clean"
        if [ "$sv" -ge "$sh" ] && [ "$sd" = false ]; then schema_ok=yes; fi
      fi
      if [ "$schema_ok" = yes ]; then
        first_wrong=""
      else
        [ -n "$first_wrong" ] || first_wrong=$(date +%s)
        if [ $(( $(date +%s) - first_wrong )) -ge "$settle" ]; then
          echo "::error::$rev serves $want, but the database is at $sv (dirty $sd) and the image's head is $sh: a $mode needs $need, and waiting cannot change that (runbook: docs/runbooks/environment-release.md, When a migrate fails)"
          exit 1
        fi
      fi
    else
      # A null or unreadable field rides to the timeout: one failed read
      # on the flight can clear.
      first_wrong=""
    fi
  else
    first_wrong=""
  fi
  if [ "$schema_ok" = yes ] && [ "$weight" = "100" ]; then
    [ -z "$notice" ] || echo "$notice"
    echo "$rev answers /readyz with $want, schema ${sv:-none} of head ${sh:-none}, and holds 100% traffic: the new build is serving"
    exit 0
  fi
  expired && { echo "::error::$rev not serving $want before the timeout (provisioning=${prov:-none} running=${run:-none} traffic=${weight:-none}; /readyz status=$code sha=${got_sha:-none} revision=${got_rev:-none} schemaVersion=${sv:-none} schemaDirty=${sd:-none} schemaHead=${sh:-none})"; exit 1; }
  sleep "$poll"
done
