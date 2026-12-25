#!/bin/sh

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
