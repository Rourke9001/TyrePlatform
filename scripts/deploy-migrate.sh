#!/usr/bin/env bash
# Starts caj-migrate-<env> and judges its execution (TYRE-434, ADR-0028, U280;
# spec 5.5 of docs/superpowers/specs/2026-12-08-migrate-first-deploy-design.md).
# The deploy runs it before the app template applies, so a failure here ends
# the api job before any revision changes. It never reads the job's log: the
# repo is public and a failed statement's error can quote a row
# (NFR-PRV-007), so a failure names where the owner reads it instead. It
# never retries a start or forces a version: a retry over a failed file only
# meets the dirty flag.
#
# usage: deploy-migrate.sh TARGET [BOUND_SECONDS]
#   TARGET staging or prod. BOUND_SECONDS defaults to 2100, the job's
#   1800 s replicaTimeout plus five minutes. MIGRATE_POLL_SECONDS, default
#   10, is the wait between status reads.
# Exit 0 on Succeeded, 1 refuses with one ::error:: line, 2 is usage.
set -euo pipefail

usage() {
  echo "usage: $0 staging|prod [BOUND_SECONDS]" >&2
  exit 2
}

[ "$#" -ge 1 ] && [ "$#" -le 2 ] || usage
target=$1 bound=${2:-2100} poll=${MIGRATE_POLL_SECONDS:-10}
case "$target" in staging | prod) ;; *) usage ;; esac
[[ "$bound" =~ ^[0-9]+$ ]] || usage
[[ "$poll" =~ ^[0-9]+$ ]] || usage

rg="rg-tyre-$target" job="caj-migrate-$target" ws="log-tyre-$target"
runbook="(runbook: docs/runbooks/environment-release.md, When a migrate fails)"

refuse() {
  echo "::error::$1"
  exit 1
}

# A job's name is in ContainerAppName_s, and an execution's replica is
# <execution>-<5 chars> in ContainerGroupName_s (TYRE-434).
where() {
  echo "read its log in $ws: ContainerAppConsoleLogs_CL | where ContainerAppName_s == '$job' and ContainerGroupName_s startswith '$1-' | project TimeGenerated, Log_s | order by TimeGenerated asc $runbook"
}

# Every az call is written `if ! v=$(...)`: under set -e a bare failure would
# end the script before its ::error:: line names the rule.
if ! exec_name=$(az containerapp job start -g "$rg" -n "$job" --query name -o tsv); then
  refuse "cannot start $job (az's error is above), so no migration ran and nothing changed $runbook"
fi
# az -o tsv on Windows ends each line in a CR, as scripts/deploy-roles.sh reads.
exec_name=${exec_name//$'\r'/}
# A name this script cannot follow is refused before any poll: the start may
# have taken, so the message says the job may be running.
[[ "$exec_name" =~ ^$job-[a-z0-9]+$ ]] \
  || refuse "$job was started but az returned no execution name this script can follow, so the job may be running: read its executions with az containerapp job execution list -g $rg -n $job, and its log in $ws $runbook"

echo "deploy-migrate: $job execution $exec_name started"
started=$SECONDS last=unread
while :; do
  # A failed or empty read is no answer: read again, up to the bound. So is
  # Unknown, which Azure's JobExecutionRunningState lists with no meaning
  # (Container Apps REST, Jobs Executions, api-version 2026-07-01; TYRE-434).
  if ! status=$(az containerapp job execution show -g "$rg" -n "$job" --job-execution-name "$exec_name" --query properties.status -o tsv); then
    status=""
  fi
  status=${status//$'\r'/}
  status=${status//$'\n'/ }
  case "$status" in
    Succeeded)
      echo "deploy-migrate: $job execution $exec_name Succeeded"
      exit 0 ;;
    Running | Processing | Unknown | "") ;;
    Failed | Stopped | Degraded)
      refuse "$job execution $exec_name ended $status: $(where "$exec_name")" ;;
    *)
      refuse "$job execution $exec_name ended $status, a status this script does not know, so it is not a pass: $(where "$exec_name")" ;;
  esac
  if [ -n "$status" ] && [ "$status" != "$last" ]; then
    echo "deploy-migrate: $job execution $exec_name is $status"
    last=$status
  fi
  if [ $((SECONDS - started)) -ge "$bound" ]; then
    refuse "$job execution $exec_name is still $last after ${bound}s and may still be running: $(where "$exec_name")"
  fi
  sleep "$poll"
done
