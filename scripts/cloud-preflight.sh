#!/usr/bin/env bash
# What a cloud-mode gate checks before its first step (TYRE-497).
# go: the Go that api/ selects is on api/go.mod's minor, since another minor
# formats and vets differently (TYRE-379), and has the gofmt cloud mode runs
# (Makefile, GOFMT).
# env: the six database variables come from the environment, since cloud mode
# defines no default for them (TYRE-497).
# migrate: MIGRATE starts with its command word, which the provisioning test
# takes alone (Makefile, PROVISION_MIGRATE; the spec's lead's call 13).
# Builtins and go only: its tests run it on a PATH of stubs.
# usage: bash scripts/cloud-preflight.sh <go|env|migrate>
set -uo pipefail

usage() {
  echo "usage: bash scripts/cloud-preflight.sh <go|env|migrate>" >&2
  exit 2
}
[ "$#" -eq 1 ] || usage

case ${BASH_SOURCE[0]} in
  */*) here=${BASH_SOURCE[0]%/*} ;;
  *) here=. ;;
esac
root=$(cd "$here/.." && pwd)

check_go() {
  local line want="" found goroot
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ "${line%$'\r'}" =~ ^go[[:space:]]+([0-9]+\.[0-9]+)([^0-9]|$) ]]; then
      want=${BASH_REMATCH[1]}
      break
    fi
  done <"$root/api/go.mod"
  if [ -z "$want" ]; then
    echo "cloud mode: api/go.mod has no go line to check Go against" >&2
    return 1
  fi
  cd "$root/api" || return 1
  if ! command -v go >/dev/null 2>&1; then
    echo "cloud mode needs Go $want for api/ (api/go.mod), found: no go on PATH" >&2
    return 1
  fi
  if ! found=$(go env GOVERSION) || [ -z "$found" ]; then
    echo "cloud mode: go env GOVERSION failed in api/; a failed toolchain download prints Go's own error above this line" >&2
    return 1
  fi
  if ! [[ "$found" =~ ^go([0-9]+\.[0-9]+)([^0-9]|$) ]] || [ "${BASH_REMATCH[1]}" != "$want" ]; then
    echo "cloud mode needs Go $want for api/ (api/go.mod), found: $found; a Go that cannot switch toolchains (GOTOOLCHAIN=local) reports its installed version here" >&2
    return 1
  fi
  if ! goroot=$(go env GOROOT) || [ -z "$goroot" ]; then
    echo "cloud mode: go env GOROOT failed in api/; a failed toolchain download prints Go's own error above this line" >&2
    return 1
  fi
  # lint's gofmt check would stop on the shell's own error; this names the path.
  if [ ! -x "$goroot/bin/gofmt" ]; then
    echo "cloud mode: no executable gofmt at $goroot/bin/gofmt, the toolchain Go selects in api/" >&2
    return 1
  fi
}

# check_env <name...>
check_env() {
  local name value words i problems=0
  for name in "$@"; do
    value=${!name-}
    # read takes the first line only, so a blank first line is caught below.
    read -ra words <<<"$value"
    i=0
    # A command's first word follows its assignments. A TEST_* value is a URL
    # the Go tests extend with a query string, so only postgres:// or
    # postgresql:// serves, never a libpq keyword/value DSN (TYRE-487 B1), and
    # the whole value is that one URL, since pgx reads anything around it as
    # keyword/value too (TYRE-487 R6).
    case $name in
      TEST_*) ;;
      *)
        while [ "$i" -lt "${#words[@]}" ] && [[ "${words[$i]}" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; do
          i=$((i + 1))
        done
        ;;
    esac
    if [ "${#words[@]}" -eq 0 ] && [ -n "${value//[[:space:]]/}" ]; then
      echo "cloud mode: $name starts with a line break. Start the session on the \"TyrePlatform\" cloud environment, which sets it." >&2
      problems=$((problems + 1))
    elif [ "${#words[@]}" -eq 0 ]; then
      echo "cloud mode: $name is unset or empty. Start the session on the \"TyrePlatform\" cloud environment, which sets it." >&2
      problems=$((problems + 1))
    elif [[ $name == TEST_* && ( "$value" =~ [[:space:]] || ( "$value" != postgres://* && "$value" != postgresql://* ) ) ]]; then
      echo "cloud mode: $name is not one postgres:// URL, and the Go tests add a query string to it. Start the session on the \"TyrePlatform\" cloud environment, which sets it." >&2
      problems=$((problems + 1))
    elif [ "$i" -ge "${#words[@]}" ]; then
      echo "cloud mode: $name is not a command. Start the session on the \"TyrePlatform\" cloud environment, which sets it." >&2
      problems=$((problems + 1))
    elif [ "${words[$i]}" = docker ]; then
      echo "cloud mode: $name is a docker command, and a cloud session has no Docker daemon. Start the session on the \"TyrePlatform\" cloud environment, which sets it." >&2
      problems=$((problems + 1))
    fi
  done
  [ "$problems" -eq 0 ]
}

check_migrate() {
  local words
  read -ra words <<<"${MIGRATE-}"
  if [ "${#words[@]}" -gt 0 ] && [[ "${words[0]}" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; then
    echo "cloud mode: MIGRATE starts with the assignment ${words[0]}, and the provisioning test runs its first word as the migrate binary. Start MIGRATE with the binary." >&2
    return 1
  fi
  # The Makefile takes the first word alone and the test runs it unquoted:
  # no tilde expansion, no quote removal, Make expands a $ in it as its own
  # variable, and a wrapper would get -path=db/migrations as its own argument
  # (TYRE-487 A1, R5).
  if [ "${#words[@]}" -gt 0 ] && { [[ "${words[0]}" == [~\'\"]* || "${words[0]}" == *'$'* ]] ||
    [[ "${words[0]##*/}" =~ ^(env|timeout|nice|nohup|command|sudo|exec)$ ]]; }; then
    echo "cloud mode: MIGRATE starts with ${words[0]}, and the provisioning test runs its first word as written, as the migrate binary. Start MIGRATE with the binary's path." >&2
    return 1
  fi
  check_env MIGRATE
}

case $1 in
  go) check_go ;;
  env) check_env PSQL_SUPER PSQL_APP MIGRATE TEST_DATABASE_URL TEST_ADMIN_DATABASE_URL TEST_JOB_DATABASE_URL ;;
  migrate) check_migrate ;;
  *) usage ;;
esac
