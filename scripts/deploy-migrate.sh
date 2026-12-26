#!/usr/bin/env bash
# Never print the job's log here: this repo's Actions logs are public, and a
# failed statement's error can quote a row of tenant data.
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

# For a job, Azure logs put the job's name in ContainerAppName_s and
# <execution>-<5 chars> in ContainerGroupName_s.
where() {
  echo "read its log in $ws: ContainerAppConsoleLogs_CL | where ContainerAppName_s == '$job' and ContainerGroupName_s startswith '$1-' | project TimeGenerated, Log_s | order by TimeGenerated asc $runbook"
}

if ! exec_name=$(az containerapp job start -g "$rg" -n "$job" --query name -o tsv); then
  refuse "cannot start $job (az's error is above), so no migration ran and nothing changed $runbook"
fi
exec_name=${exec_name//$'\r'/}
[[ "$exec_name" =~ ^$job-[a-z0-9]+$ ]] \
  || refuse "$job was started but az returned no execution name this script can follow, so the job may be running: read its executions with az containerapp job execution list -g $rg -n $job, and its log in $ws $runbook"

echo "deploy-migrate: $job execution $exec_name started"
deadline=$(($(date +%s) + bound)) last=unread
while :; do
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
  if [ "$(date +%s)" -ge "$deadline" ]; then
    refuse "$job execution $exec_name is still $last after ${bound}s and may still be running: $(where "$exec_name")"
  fi
  sleep "$poll"
done
