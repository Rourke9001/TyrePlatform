#!/bin/sh
# The migrate image's entry, run by caj-migrate-<env> (TYRE-434, ADR-0028).
# A job's console lines go to Log Analytics, and a failed statement's error
# quotes row values, so a job line never carries the error's text
# (NFR-PRV-007; api/CLAUDE.md, The job subcommand; spec lead's call 15).
# Production's template runs it quiet: an exit code and a version, nothing
# of migrate's own. Staging's runs it full, since staging holds no real data
# (ADR-0017) and is where a broken file is found.
#
# usage: migrate-entry.sh full|quiet DATABASE_URL
#   The URL carries no password; migrate reads PGPASSWORD from the job's
#   Key Vault reference. Exits with migrate up's code; 2 is usage.
# POSIX sh: the pinned image's shell is busybox.

mode=${1:-}
url=${2:-}
case "$mode" in
  full | quiet) ;;
  *) echo "usage: $0 full|quiet DATABASE_URL" >&2; exit 2 ;;
esac
[ -n "$url" ] || { echo "usage: $0 full|quiet DATABASE_URL" >&2; exit 2; }

if [ "$mode" = full ]; then
  exec migrate -path=/migrations -database "$url" up
fi

migrate -path=/migrations -database "$url" up >/dev/null 2>&1
up=$?
echo "migrate-entry: up exited $up"

# Only a whole answer of one version line is printed: a per-line match would
# pass a second line, which could be an error quoting a row.
v=$(migrate -path=/migrations -database "$url" version 2>&1)
vexit=$?
nl='
'
case "$v" in
  *"$nl"*) readable=no ;;
  *) if printf '%s\n' "$v" | grep -Eqx '[0-9]+( \(dirty\))?'; then readable=yes; else readable=no; fi ;;
esac
if [ "$readable" = yes ]; then
  echo "migrate-entry: version $v"
else
  echo "migrate-entry: version unreadable (migrate version exited $vexit)"
fi
exit "$up"
