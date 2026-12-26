#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

db='' api='' web='' tools=''
everything() { db=1 api=1 web=1 tools=1; }

files=''
if [ "${1:-}" = all ]; then
  everything
elif base=$(git merge-base origin/develop HEAD 2>/dev/null); then
  files=$({
    git diff --name-only --no-renames "$base"
    git ls-files --others --exclude-standard
  } | LC_ALL=C sort -u)
else
  echo "No merge base with origin/develop, so everything runs."
  everything
fi

while IFS= read -r file; do
  file=${file%$'\r'}
  case $file in
    '') ;;
    docs/runbooks/provision-a-tenant.md | scripts/provision-tenant.test.sh | scripts/load-tenant-file.sh | scripts/routines*.mjs) db=1 tools=1 ;;
    scripts/database.sh | scripts/role-lock.sh) db=1 api=1 tools=1 ;;
    scripts/write-web-config.mjs | scripts/read-env.mjs) web=1 tools=1 ;;
    .claude/* | .githooks/* | .github/* | infra/* | scripts/* | Makefile) tools=1 ;;
    db/routines/*) db=1 api=1 tools=1 ;;
    docs/* | *.md) ;;
    db/*) db=1 api=1 tools=1 ;;
    api/go.mod) api=1 tools=1 ;;
    api/*) api=1 ;;
    web/*) web=1 ;;
    *)
      echo "No rule for $file, so everything runs."
      everything
      ;;
  esac
done <<<"$files"

# lint and web-production both write web/dist, so they share a group.
groups=("lint${web:+ web-production}")
if [ -n "$db$api" ]; then
  groups+=("${CHECK_CLOUD:+cloud-env-check }db-reset${db:+ db-test db-test-privileged db-routines-check db-provision-test}${api:+ api-test}")
fi
if [ -n "$web" ]; then groups+=(web-test); fi
if [ -n "$tools" ]; then groups+=(tools-test); fi

at_once=${#groups[@]}
if [ -n "${CHECK_CLOUD:-}" ] || [ "$(nproc)" -lt 8 ]; then at_once=1; fi

work=$(mktemp -d)
export CHECK_RUN=${work##*/}
trap 'rm -rf "$work"' EXIT
declare -A logs=()

run_group() {
  local target started
  for target in "$@"; do
    started=$SECONDS
    echo "== make $target"
    if ! make "$target"; then
      : >"$work/$target.failed"
      return 1
    fi
    echo "$((SECONDS - started))" >"$work/$target.passed"
  done
}

finish_one() {
  local pid
  wait -n -p pid "${!logs[@]}" || true
  cat "${logs[$pid]}"
  unset "logs[$pid]"
}

signal_groups() {
  local pid
  for pid in "${!logs[@]}"; do kill "-$1" -- "-$pid" 2>/dev/null || true; done
}

groups_ended() {
  local pid i
  for ((i = 0; i < 100; i++)); do
    for pid in "${!logs[@]}"; do
      if kill -0 -- "-$pid" 2>/dev/null; then
        sleep 0.1
        continue 2
      fi
    done
    return 0
  done
  return 1
}

# MSYS cannot end a Windows program that ignored INT, and taskkill can.
end_windows_programs() {
  command -v taskkill >/dev/null || return 0
  local pid windows_pid
  for pid in "${!logs[@]}"; do
    for windows_pid in $(ps -e | awk -v group="$pid" '$3 == group { print $4 }'); do
      taskkill //F //T //PID "$windows_pid" >/dev/null 2>&1 || true
    done
  done
}

end_containers() {
  command -v docker >/dev/null || return 0
  local container
  for container in $(docker ps -q --filter "label=check-run=$CHECK_RUN"); do
    docker kill "$container" >/dev/null 2>&1 || true
  done
}

# INT comes first, so that each program can clean up after itself.
stop() {
  trap '' INT TERM HUP
  signal_groups INT
  if ! groups_ended; then
    end_windows_programs
    signal_groups TERM
    groups_ended || true
  fi
  end_containers
  echo "Stopped before every target had run."
  exit 130
}
trap stop INT TERM HUP

# Each group gets a process group of its own, so that stop reaches all of it.
set -m
for group in "${groups[@]}"; do
  [ "${#logs[@]}" -lt "$at_once" ] || finish_one
  log="$work/${group%% *}.log"
  # shellcheck disable=SC2086
  run_group $group >"$log" 2>&1 </dev/null &
  logs[$!]=$log
done
while [ "${#logs[@]}" -gt 0 ]; do finish_one; done

failed_steps() {
  sed -nE -e 's/^make.*\*\*\* \[.*: ([a-z0-9_-]+)\] .*/\1/p' \
    -e "s/^make.*\*\*\* No rule to make target '([^']+)'.*/\1/p" "$2" | grep -vxF -- "$1" | paste -sd' ' - || true
}

echo
missed=()
for group in "${groups[@]}"; do
  for target in $group; do
    if [ -e "$work/$target.passed" ]; then
      echo "passed: $target, $(cat "$work/$target.passed") s"
    elif [ -e "$work/$target.failed" ]; then
      steps=$(failed_steps "$target" "$work/${group%% *}.log")
      missed+=("FAILED: $target${steps:+, in $steps}")
    else
      missed+=("DID NOT RUN: $target")
    fi
  done
done
if [ "${#missed[@]}" -gt 0 ]; then
  printf '%s\n' "${missed[@]}"
  exit 1
fi
echo "All passed in $SECONDS s: database=${db:-0} api=${api:-0} web=${web:-0} tools=${tools:-0}"
