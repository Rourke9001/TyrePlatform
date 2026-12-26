#!/usr/bin/env bash
# Roles belong to the server, so two runs that change one at the same moment fail, each in
# a database of its own. This runs one command at a time.
set -euo pipefail

if [ "$#" -lt 2 ]; then
  echo "usage: bash scripts/role-lock.sh <postgres container> <command> [argument ...]" >&2
  exit 2
fi
container=$1
shift
export MSYS_NO_PATHCONV=1

exec {input}<&0
coproc holder { docker exec -i "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qAt 2>&1; }
echo "SELECT 'held' FROM pg_advisory_lock(557);" >&"${holder[1]}"
answer=""
read -r answer <&"${holder[0]}" || true
if [ "$answer" != held ]; then
  echo "role-lock.sh: no lock on the roles of $container: ${answer:-psql said nothing}" >&2
  exit 1
fi

status=0
"$@" <&"$input" || status=$?
exit "$status"
