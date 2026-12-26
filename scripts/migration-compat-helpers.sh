# Sourced by the tests of migration-compat.sh.

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
script="$here/migration-compat.sh"
. "$here/test-helpers.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/home"

export HOME="$work/home" XDG_CONFIG_HOME="$work/home" GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=compat GIT_AUTHOR_EMAIL=compat@example.test
export GIT_COMMITTER_NAME=compat GIT_COMMITTER_EMAIL=compat@example.test

fails=0

report() {
  local name=$1 problem=$2 output=$3
  if [ -n "$problem" ]; then
    echo "FAIL: $name ($problem)"
    printf '%s\n' "$output" | sed 's/^/    /'
    fails=$((fails + 1))
  else
    echo "ok: $name"
  fi
}

finish() {
  local suite=$1
  [ "$fails" -eq 0 ] || { echo "$fails $suite case(s) failed"; exit 1; }
  echo "$suite: all cases pass"
}

put_file() {
  local file=$1 text=$2
  mkdir -p "$(dirname "$file")"
  printf '%s\n' "$text" >"$file"
}

# A stub answer may hold several JSON documents, one for each page. As with the
# real gh, only --paginate reads past the first.
cat >"$work/bin/gh" <<'EOF'
#!/usr/bin/env bash
called="$*" pages=first
if [ "${2:-}" = --paginate ]; then pages=all; set -- "$1" "${@:3}"; fi
if [ "$#" -ne 4 ] || [ "$1" != api ] || [ "$3" != --jq ]; then
  echo "unexpected gh call: $called" >>"$STUB_DIR/bad-call"; exit 3
fi
path=$2 filter=$4
printf '%s\n' "$path" >>"$STUB_DIR/gh-calls"
answer="$STUB_DIR/gh/${path//[\/?&=.]/_}.json"
[ -f "$answer" ] || { echo "HTTP 404: Not Found" >&2; exit 1; }
if [ "$pages" = all ]; then jq -r "$filter" <"$answer"; else jq -nr "input | $filter" <"$answer"; fi | tr -d '\r'
EOF
cat >"$work/bin/curl" <<'EOF'
#!/usr/bin/env bash
out="" url="" maxtime=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --max-time) maxtime=$2; shift ;;
    -o) out=$2; shift ;;
    -w) shift ;;
    -s) ;;
    *) url=$1 ;;
  esac
  shift
done
if [ -z "$maxtime" ] || [ "$url" != "http://localhost:18080/readyz" ]; then
  echo "unexpected curl call: url=$url max-time=$maxtime" >>"$STUB_DIR/bad-call"; exit 3
fi
n=0
[ ! -f "$STUB_DIR/curl-calls" ] || read -r n <"$STUB_DIR/curl-calls"
n=$((n + 1))
echo "$n" >"$STUB_DIR/curl-calls"
pick() {
  local part=$1
  picked=""
  if [ -f "$STUB_DIR/readyz.$n.$part" ]; then read -r picked <"$STUB_DIR/readyz.$n.$part"
  elif [ -f "$STUB_DIR/readyz.$part" ]; then read -r picked <"$STUB_DIR/readyz.$part"; fi
}
pick body
[ -z "$picked" ] || printf '%s' "$picked" >"$out"
pick code
printf '%s' "$picked"
pick exit
exit "${picked:-0}"
EOF
export STUB_DIR="$work" PATH="$work/bin:$PATH" MC_POLL_SECONDS=0
chmod +x "$work/bin/gh" "$work/bin/curl"
stub_clock "$work/bin" "$work/curl-calls"
require_stubs_on_path "$work/bin" gh curl date

gh_file() { local path=$1; echo "$work/gh/${path//[\/?&=.]/_}.json"; }
gh_answer() { local path=$1 json=$2; printf '%s' "$json" >"$(gh_file "$path")"; }
gh_drop() { local path=$1; rm -f "$(gh_file "$path")"; }

deploys_path() { local branch=$1; echo "repos/o/r/actions/workflows/ci.yml/runs?branch=$branch&event=push&per_page=100"; }
dispatches_path() { local branch=$1; echo "repos/o/r/actions/workflows/deploy.yml/runs?branch=$branch&event=workflow_dispatch&per_page=100"; }
runs_path=$(deploys_path main)
rollbacks_path=$(dispatches_path main)
staging_runs_path=$(deploys_path develop)
staging_rollbacks_path=$(dispatches_path develop)
jobs_path() { local run=$1; echo "repos/o/r/actions/runs/$run/jobs?filter=all&per_page=100"; }

deploy_jobs() {
  local environment=$1 api=$2 web=${3:-skipped}
  printf '{"jobs":[{"name":"Deploy %s / Web to Static Web Apps","conclusion":"%s"},{"name":"Deploy %s / API to Container Apps","conclusion":"%s","completed_at":"2026-12-01T10:00:00Z"}]}' \
    "$environment" "$web" "$environment" "$api"
}
production_jobs() { deploy_jobs production "$@"; }
staging_jobs() { deploy_jobs staging "$@"; }

gh_reset() {
  rm -rf "$work/gh" "$work/gh-calls" "$work/bad-call"
  mkdir "$work/gh"
  gh_answer "$rollbacks_path" '{"workflow_runs":[]}'
  gh_answer "$staging_rollbacks_path" '{"workflow_runs":[]}'
}

go_event() {
  local action=$1 package=$2 test=${3:-}
  printf '{"Action":"%s","Package":"%s"%s}\n' "$action" "$package" "${test:+,\"Test\":\"$test\"}"
}

real_jq=$(command -v jq)
mkdir -p "$work/jqshim"
cat >"$work/jqshim/jq" <<EOF
#!/usr/bin/env bash
if [ -n "\${JQ_FAIL_MATCH:-}" ]; then
  for a in "\$@"; do
    if [[ "\$a" == *"\$JQ_FAIL_MATCH"* ]]; then
      n=\$(( \$(cat "\$STUB_DIR/jq-calls" 2>/dev/null || echo 0) + 1 ))
      echo "\$n" >"\$STUB_DIR/jq-calls"
      [ "\$n" -le "\${JQ_FAIL_AFTER:-0}" ] || { echo "jq: error (stub)" >&2; exit 5; }
    fi
  done
fi
exec "$real_jq" "\$@"
EOF
chmod +x "$work/jqshim/jq"
