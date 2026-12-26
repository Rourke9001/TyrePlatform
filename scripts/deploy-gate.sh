#!/usr/bin/env bash
set -euo pipefail
usage() { echo "usage: $0 RESOURCE_GROUP APP REVISION_SUFFIX EXPECTED_SHA deploy|rollback [TIMEOUT_SECONDS]" >&2; exit 2; }
[ "$#" -ge 5 ] && [ "$#" -le 6 ] || usage
rg=$1 app=$2 suffix=$3 want=$4 mode=$5 timeout=${6:-600}
case "$mode" in deploy | rollback) ;; *) usage ;; esac
[[ "$timeout" =~ ^[0-9]+$ ]] || usage
poll=${GATE_POLL_SECONDS:-10}
readyz_cache_seconds=${GATE_READYZ_CACHE_SECONDS:-5}
deadline=$(( $(date +%s) + timeout ))
rev="$app--$suffix"
. "$(dirname "$0")/readyz.sh"

expired() { [ "$(date +%s)" -ge "$deadline" ]; }

fqdn=$(az containerapp show -g "$rg" -n "$app" --query properties.configuration.ingress.fqdn -o tsv)
body=$(mktemp)
trap 'rm -f "$body"' EXIT

# With minReplicas 0 only a request wakes a replica, so every pass calls
# /readyz.
prov="" run="" weight="" code="" first_wrong=""

while :; do
  state=$(az containerapp revision show -g "$rg" -n "$app" --revision "$rev" \
            --query "[properties.provisioningState, properties.runningState, properties.trafficWeight]" \
            -o tsv 2>/dev/null | tr '\n' '\t' || true)
  IFS=$'\t' read -r prov run weight _ <<<"$state" || true
  case "$prov $run" in
    *Failed*) echo "::error::$rev failed: provisioning=$prov running=$run"; exit 1 ;;
  esac
  : >"$body"
  code=$(curl -s --max-time 30 -o "$body" -w '%{http_code}' "https://$fqdn/readyz") || code=000
  read_readyz "$body"
  serves=no notice=""
  if [ "$code" = "200" ] && [ "$ready_sha" = "$want" ] && [ "$ready_revision" = "$rev" ]; then
    serves=$(schema_verdict "$mode")
    if [ "$serves" = unreported ] && [ "$mode" = rollback ]; then
      serves=yes
      notice="::notice::$rev reports no schema fields: its image is older than those fields, so the rollback floor is the owner's to hold (runbook, Roll back)"
    fi
  fi
  if [ "$serves" = no_match ]; then
    [ -n "$first_wrong" ] || first_wrong=$(date +%s)
    if [ $(( $(date +%s) - first_wrong )) -ge "$readyz_cache_seconds" ]; then
      need="the two equal and clean"
      [ "$mode" = deploy ] || need="the database at or above the head and clean"
      echo "::error::$rev serves $want, but the database is at $schema_version (dirty $schema_dirty) and the image's head is $schema_head: a $mode needs $need, and waiting cannot change that (runbook: docs/runbooks/environment-release.md, When a migrate fails)"
      exit 1
    fi
  else
    first_wrong=""
  fi
  if [ "$serves" = yes ] && [ "$weight" = "100" ]; then
    [ -z "$notice" ] || echo "$notice"
    echo "$rev answers /readyz with $want, schema ${schema_version:-none} of head ${schema_head:-none}, and holds 100% traffic: the new build is serving"
    exit 0
  fi
  expired && { echo "::error::$rev not serving $want before the timeout (provisioning=${prov:-none} running=${run:-none} traffic=${weight:-none}; /readyz status=$code sha=${ready_sha:-none} revision=${ready_revision:-none} schemaVersion=${schema_version:-none} schemaDirty=${schema_dirty:-none} schemaHead=${schema_head:-none})"; exit 1; }
  sleep "$poll"
done
