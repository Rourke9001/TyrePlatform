#!/usr/bin/env bash
# make db-up in a cloud session: the "TyrePlatform" environment sets the
# cluster up and leaves it stopped, and the container keeps nothing that was
# only running, so every session starts it here (TYRE-497).
# Builtins, pg_isready, pg_ctlcluster and sleep only: its tests run it on a
# PATH of stubs.
# usage: bash scripts/cloud-db-up.sh <port>
set -uo pipefail

if [ "$#" -ne 1 ] || ! [[ "$1" =~ ^[0-9]+$ ]]; then
  echo "usage: bash scripts/cloud-db-up.sh <port>" >&2
  exit 2
fi
port=$1
env_hint='the "TyrePlatform" cloud environment sets this cluster up'

pg_isready -h localhost -p "$port" -q
st=$?
case $st in
  0) exit 0 ;;
  # 1 is a server still starting: a second start fails on a running cluster.
  1) ;;
  2)
    if ! command -v pg_ctlcluster >/dev/null 2>&1; then
      echo "cloud mode: no Postgres answers on $port and pg_ctlcluster is not installed; $env_hint" >&2
      exit 1
    fi
    if ! pg_ctlcluster 16 main start; then
      echo "cloud mode: pg_ctlcluster 16 main start failed; $env_hint" >&2
      exit 1
    fi
    ;;
  *)
    echo "cloud mode: pg_isready exited $st; $env_hint" >&2
    exit 1
    ;;
esac

for _ in {1..60}; do
  sleep 0.5
  pg_isready -h localhost -p "$port" -q && exit 0
done
echo "cloud mode: no Postgres answered on $port within 30 s; $env_hint" >&2
exit 1
