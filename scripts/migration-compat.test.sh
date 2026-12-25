#!/usr/bin/env bash
# Cases for scripts/migration-compat.sh (TYRE-508, spec D7:
# docs/superpowers/specs/2026-12-13-migration-old-image-check-design.md).
# git runs for real on repositories built here; gh, curl, docker, psql and
# python3 are stubs, each asserted to be the one on PATH before a case uses
# it (docs/lessons.md, 2026-11-11).
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
script="$here/migration-compat.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/home"

# No host config, hook or signing setting can change a result.
export HOME="$work/home" XDG_CONFIG_HOME="$work/home" GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=compat GIT_AUTHOR_EMAIL=compat@example.test
export GIT_COMMITTER_NAME=compat GIT_COMMITTER_EMAIL=compat@example.test

fails=0

# run_case NAME WANT_EXIT WANT_STDOUT FRAGMENT COMMAND...
# WANT_STDOUT of * skips the stdout compare; a non-empty FRAGMENT must appear
# in stdout or stderr. A stub that saw a call it does not answer leaves
# bad-call, which fails the case whatever the exit was.
run_case() {
  local name=$1 want=$2 want_out=$3 frag=$4 out err got why=""
  shift 4
  rm -f "$work/bad-call"
  out=$("$@" 2>"$work/stderr")
  got=$?
  err=$(cat "$work/stderr")
  if [ -e "$work/bad-call" ]; then
    why="stub: $(cat "$work/bad-call")"
  elif [ "$got" -ne "$want" ]; then
    why="exit $got, wanted $want"
  elif [ "$want_out" != "*" ] && [ "$out" != "$want_out" ]; then
    why="stdout '$out', wanted '$want_out'"
  fi
  if [ -z "$why" ] && [ -n "$frag" ] && [[ "$out
$err" != *"$frag"* ]]; then
    why="no '$frag' in the output"
  fi
  if [ -n "$why" ]; then
    echo "FAIL: $name ($why)"
    printf '%s\n%s\n' "$out" "$err" | sed 's/^/    /'
    fails=$((fails + 1))
  else
    echo "ok: $name"
  fi
}

# in_repo DIR ARGS...: the script with DIR as the working directory.
in_repo() {
  local dir=$1
  shift
  (cd "$dir" && bash "$script" "$@")
}

# --- git repository for the added cases (D1) ---
r="$work/added"
g() { git -C "$r" "$@"; }
put() { # path content
  mkdir -p "$(dirname "$r/$1")"
  printf '%s\n' "$2" >"$r/$1"
}
git init -q -b develop "$r"
put db/migrations/000001_a.up.sql "select 1;"
put db/migrations/000001_a.down.sql "select 1;"
g add -A && g commit -q -m c1
first=$(g rev-parse HEAD)
g branch topic
put db/migrations/000002_b.up.sql "select 2;"
put db/migrations/000002_b.down.sql "select 2;"
g add -A && g commit -q -m base
base=$(g rev-parse HEAD)
g checkout -q topic
put db/migrations/000003_c.up.sql "select 3;"
put db/migrations/000003_c.down.sql "select 3;"
put db/migrations/000001_a.up.sql "select 11;"
put db/migrations/notes.md "notes"
put api/x.go "package x"
g add -A && g commit -q -m topic
head=$(g rev-parse HEAD)

g checkout -q -b two "$first"
put db/migrations/000004_d.up.sql "select 4;"
put db/migrations/000004_d.down.sql "select 4;"
g add -A && g commit -q -m d
put db/migrations/000003_c.up.sql "select 3;"
put db/migrations/000003_c.down.sql "select 3;"
g add -A && g commit -q -m c
two=$(g rev-parse HEAD)

g checkout -q -b renamed "$first"
g mv db/migrations/000001_a.up.sql db/migrations/000005_a.up.sql
g mv db/migrations/000001_a.down.sql db/migrations/000005_a.down.sql
g commit -q -m renamed
renamed=$(g rev-parse HEAD)

g checkout -q -b none "$first"
put api/x.go "package x"
g add -A && g commit -q -m none
none=$(g rev-parse HEAD)

g checkout -q -b notes "$first"
put db/migrations/notes.md "notes"
g add -A && g commit -q -m notes
notes=$(g rev-parse HEAD)

# D1
run_case "added: an added pair is one number; the base's own and a modified file are not" 0 "000003" "" in_repo "$r" added "$base" "$head"
run_case "added: two added migrations, sorted" 0 "000003 000004" "" in_repo "$r" added "$base" "$two"
run_case "added: a migration renamed onto a new number counts as added" 0 "000005" "" in_repo "$r" added "$base" "$renamed"
run_case "added: nothing added prints an empty line" 0 "" "" in_repo "$r" added "$base" "$none"
run_case "added: a file under db/migrations that is not a migration does not count" 0 "" "" in_repo "$r" added "$base" "$notes"
run_case "added: an unknown sha is red" 1 "*" "::error::" in_repo "$r" added "$base" ffffffffffffffffffffffffffffffffffffffff
run_case "added: one argument is usage" 2 "*" "" in_repo "$r" added "$base"
run_case "an unknown subcommand is usage" 2 "*" "" in_repo "$r" promote

# --- the stubs (D2 onward) ---
# gh answers only `api PATH --jq EXPR`, from a fixture named by the path with
# each of / ? & = . turned to _, through real jq. Any other call is recorded.
cat >"$work/bin/gh" <<'EOF'
#!/usr/bin/env bash
if [ "$#" -ne 4 ] || [ "$1" != api ] || [ "$3" != --jq ]; then
  echo "unexpected gh call: $*" >>"$STUB_DIR/bad-call"; exit 3
fi
printf '%s\n' "$2" >>"$STUB_DIR/gh-calls"
f="$STUB_DIR/gh/$(printf '%s' "$2" | tr '/?&=.' '_____').json"
[ -f "$f" ] || { echo "HTTP 404: Not Found" >&2; exit 1; }
jq -r "$4" <"$f" | tr -d '\r'
EOF
chmod +x "$work/bin/gh"
export STUB_DIR="$work" PATH="$work/bin:$PATH"
# The real gh on a developer's machine is signed in, so no case runs until the
# stub is the one on PATH (docs/lessons.md, 2026-11-11).
[ "$(command -v gh)" = "$work/bin/gh" ] \
  || { echo "FAIL: gh on PATH is '$(command -v gh)', not the stub, so no case can run"; exit 1; }

gh_path_file() { printf '%s/gh/%s.json' "$work" "$(printf '%s' "$1" | tr '/?&=.' '_____')"; }
gh_answer() { mkdir -p "$work/gh"; printf '%s' "$2" >"$(gh_path_file "$1")"; } # PATH JSON
gh_drop() { rm -f "$(gh_path_file "$1")"; }

s1=$(printf '1%.0s' $(seq 40))
p1=$(printf 'a%.0s' $(seq 40))
p2=$(printf 'b%.0s' $(seq 40))
p3=$(printf 'c%.0s' $(seq 40))
p4=$(printf 'd%.0s' $(seq 40))
floor=f5c1b9c5f2288d430d735b5d84e37a959673d823
api_job="Deploy production / API to Container Apps"
runs_path='repos/o/r/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=100'
jobs_path() { echo "repos/o/r/actions/runs/$1/jobs?filter=latest&per_page=100"; }
job_json() { # API-conclusion [web-conclusion]
  printf '{"jobs":[{"name":"Deploy production / Web to Static Web Apps","conclusion":"%s"},{"name":"%s","conclusion":"%s"}]}' "${2:-skipped}" "$api_job" "$1"
}

# main runs 14 to 11, newest first; production's API job passed on 12 and 11
# (12's web job failed, so its run is red); production is before the floor.
old_shas_fixture() {
  rm -rf "$work/gh" "$work/gh-calls" "$work/bad-call"
  gh_answer "$runs_path" "{\"workflow_runs\":[{\"id\":14,\"head_sha\":\"$p4\"},{\"id\":13,\"head_sha\":\"$p3\"},{\"id\":12,\"head_sha\":\"$p2\"},{\"id\":11,\"head_sha\":\"$p1\"}]}"
  gh_answer "$(jobs_path 14)" "$(job_json failure)"
  gh_answer "$(jobs_path 13)" "$(job_json skipped)"
  gh_answer "$(jobs_path 12)" "$(job_json success failure)"
  gh_answer "$(jobs_path 11)" "$(job_json success)"
  gh_answer "repos/o/r/compare/$floor...$p2" '{"status":"behind"}'
  gh_answer "repos/o/r/compare/$floor...main" '{"status":"behind"}'
}

# D2
old_shas_fixture
run_case "old-shas: production before the floor: the base commit alone" 0 "$s1 staging" "" bash "$script" old-shas o/r "$s1"
if grep -q develop "$work/gh-calls" 2>/dev/null; then
  echo "FAIL: old-shas: staging took a lookup, so it is not the base commit"; fails=$((fails + 1))
else
  echo "ok: old-shas: staging takes no lookup"
fi
old_shas_fixture; gh_answer "repos/o/r/compare/$floor...$p2" '{"status":"ahead"}'
run_case "old-shas: production past the floor is the newest main run whose API deploy job passed, whatever the run's own result" 0 "$s1 staging"$'\n'"$p2 production" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture; gh_answer "repos/o/r/compare/$floor...$p2" '{"status":"identical"}'
run_case "old-shas: production at the floor itself counts as past" 0 "$s1 staging"$'\n'"$p2 production" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture
gh_answer "$runs_path" "{\"workflow_runs\":[{\"id\":12,\"head_sha\":\"$s1\"}]}"
gh_answer "repos/o/r/compare/$floor...$s1" '{"status":"ahead"}'
run_case "old-shas: production on the base commit is checked once" 0 "$s1 staging and production" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture; gh_answer "repos/o/r/compare/$floor...$p2" '{"status":"diverged"}'
run_case "old-shas: a diverged production is not past the floor" 0 "$s1 staging" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture
for id in 11 12; do gh_answer "$(jobs_path $id)" "$(job_json failure)"; done
run_case "old-shas: no production deploy found while main predates the floor is not red" 0 "$s1 staging" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture
for id in 11 12; do gh_answer "$(jobs_path $id)" "$(job_json failure)"; done
gh_answer "repos/o/r/compare/$floor...main" '{"status":"ahead"}'
run_case "old-shas: no production deploy found once main is past the floor is red" 1 "*" "::error::" bash "$script" old-shas o/r "$s1"
old_shas_fixture; gh_drop "$runs_path"
run_case "old-shas: a failed runs read is red" 1 "*" "::error::" bash "$script" old-shas o/r "$s1"
old_shas_fixture; gh_drop "$(jobs_path 12)"
run_case "old-shas: a failed jobs read is red" 1 "*" "::error::" bash "$script" old-shas o/r "$s1"
old_shas_fixture; gh_drop "repos/o/r/compare/$floor...$p2"
run_case "old-shas: a failed compare is red" 1 "*" "::error::" bash "$script" old-shas o/r "$s1"
old_shas_fixture
gh_answer "$runs_path" "{\"workflow_runs\":[{\"id\":12,\"head_sha\":\"abc\"}]}"
run_case "old-shas: a run sha that is not 40 hex is red" 1 "*" "::error::" bash "$script" old-shas o/r "$s1"
run_case "old-shas: a base that is not 40 hex is usage" 2 "*" "" bash "$script" old-shas o/r abc
run_case "old-shas: a repo that is not owner/name is usage" 2 "*" "" bash "$script" old-shas 'o/r;x' "$s1"

# A rename of either job turns every migration PR red once production is past
# the floor, so the workflows are held to the name the script reads (D2).
static_ok=1
grep -qF "$api_job" "$script" || static_ok=0
[ "$(tr -d '\r' <"$here/../.github/workflows/ci.yml" | grep -c '^    name: Deploy production$')" -eq 1 ] || static_ok=0
[ "$(tr -d '\r' <"$here/../.github/workflows/deploy.yml" | grep -c '^    name: API to Container Apps$')" -eq 1 ] || static_ok=0
if [ "$static_ok" -eq 1 ]; then
  echo "ok: old-shas: the job name it reads is the workflows' own"
else
  echo "FAIL: old-shas: the job name it reads is the workflows' own"; fails=$((fails + 1))
fi

# --- readiness on a newer schema (D4) ---
# curl answers only the one URL the wait polls, and only with --max-time. Call
# n reads readyz.<n>.code/.body/.exit when present, else readyz.code/.body/.exit.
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
n=$(( $(cat "$STUB_DIR/curl-calls" 2>/dev/null || echo 0) + 1 ))
echo "$n" >"$STUB_DIR/curl-calls"
pick() { # suffix
  if [ -f "$STUB_DIR/readyz.$n.$1" ]; then cat "$STUB_DIR/readyz.$n.$1"
  elif [ -f "$STUB_DIR/readyz.$1" ]; then cat "$STUB_DIR/readyz.$1"; fi
}
body=$(pick body)
[ -z "$body" ] || printf '%s' "$body" >"$out"
printf '%s' "$(pick code)"
ex=$(pick exit)
exit "${ex:-0}"
EOF
chmod +x "$work/bin/curl"
[ "$(command -v curl)" = "$work/bin/curl" ] \
  || { echo "FAIL: curl on PATH is '$(command -v curl)', not the stub, so no case can run"; exit 1; }

readyz_reset() { rm -f "$work"/readyz* "$work/curl-calls"; }
readyz() { printf '%s' "$2" >"$work/readyz.$1"; } # SUFFIX VALUE
ready_body() { # VERSION DIRTY HEAD [SHA]
  printf '{"status":"ready","sha":"%s","revision":"","schemaVersion":%s,"schemaDirty":%s,"schemaHead":%s}' "${4:-$s1}" "$1" "$2" "$3"
}
export MC_POLL_SECONDS=0
rdy=http://localhost:18080

# A case that must pass gets 5 s and one that must fail 1 s, so a slow stub
# call on Windows can never carry a passing case across its deadline.
readyz_reset; readyz code 200; readyz body "$(ready_body 80 false 80)"
run_case "ready: clean and at the image's head" 0 "*" "" bash "$script" ready "$rdy" "$s1" 5
readyz_reset; readyz code 200; readyz body "$(ready_body 83 false 80)"
run_case "ready: clean and above the image's head" 0 "*" "" bash "$script" ready "$rdy" "$s1" 5
readyz_reset; readyz code 200; readyz body "$(ready_body 79 false 80)"
run_case "ready: behind the image's head" 1 "*" "did not answer ready" bash "$script" ready "$rdy" "$s1" 1
readyz_reset; readyz code 200; readyz body "$(ready_body 83 true 80)"
run_case "ready: dirty" 1 "*" "schemaDirty=true" bash "$script" ready "$rdy" "$s1" 1
readyz_reset; readyz code 200; readyz body "$(ready_body 80 false 80 "$p1")"
run_case "ready: another sha" 1 "*" "did not answer ready" bash "$script" ready "$rdy" "$s1" 1
readyz_reset; readyz code 200; readyz body "{\"status\":\"ready\",\"sha\":\"$s1\"}"
run_case "ready: no schema fields" 1 "*" "did not answer ready" bash "$script" ready "$rdy" "$s1" 1
readyz_reset; readyz 1.code 503; readyz 1.body '{"status":"unready"}'; readyz code 200; readyz body "$(ready_body 80 false 80)"
run_case "ready: unready, then ready" 0 "*" "" bash "$script" ready "$rdy" "$s1" 5
readyz_reset; readyz 1.code 000; readyz 1.exit 7; readyz code 200; readyz body "$(ready_body 80 false 80)"
run_case "ready: no answer (000, exit 7), then ready" 0 "*" "" bash "$script" ready "$rdy" "$s1" 5
run_case "ready: a timeout that is not a number is usage" 2 "*" "" bash "$script" ready "$rdy" "$s1" soon

# --- failing tests in a go test -json run (D5) ---
mkdir -p "$work/f"
ev() { printf '{"Action":"%s","Package":"%s"%s}\n' "$1" "$2" "${3:+,\"Test\":\"$3\"}"; } # ACTION PKG [TEST]
{ ev pass p TestA; ev pass p; } >"$work/f/pass.json"
{ ev pass p TestA; ev fail p TestB; ev fail p; } >"$work/f/one.json"
{ ev pass p TestA; ev fail p TestB; ev fail p TestB/case_one; ev fail p; } >"$work/f/sub.json"
{ ev pass p TestA; ev pass p; ev fail q; } >"$work/f/main.json"
sed 's/$/\r/' "$work/f/one.json" >"$work/f/crlf.json"
{ echo "not json at all"; echo "FAIL p 0.1s"; cat "$work/f/one.json"; } >"$work/f/noise.json"
{ ev pass p TestA; ev skip p TestC; } >"$work/f/skip.json"
{ ev pass p TestA; ev skip z; } >"$work/f/notests.json"
{ ev pass p; printf '{"Action":"output","Package":"p","Output":"ok\\n"}\n'; } >"$work/f/nopass.json"

run_case "failures: all passing lists nothing" 0 "" "" bash "$script" failures "$work/f/pass.json"
run_case "failures: a failing test is listed by package and name, without its package line" 0 "p TestB" "" bash "$script" failures "$work/f/one.json"
run_case "failures: a failing subtest lists itself and its parent" 0 "p TestB"$'\n'"p TestB/case_one" "" bash "$script" failures "$work/f/sub.json"
run_case "failures: a package that fails with no test failing is listed by package" 0 "q" "" bash "$script" failures "$work/f/main.json"
run_case "failures: CR LF lines read as LF" 0 "p TestB" "" bash "$script" failures "$work/f/crlf.json"
run_case "failures: a line that is not JSON is passed over" 0 "p TestB" "" bash "$script" failures "$work/f/noise.json"
run_case "failures: a skipped test is red" 1 "*" "TestC" bash "$script" failures "$work/f/skip.json"
run_case "failures: a package with no test files is not a skip" 0 "" "" bash "$script" failures "$work/f/notests.json"
run_case "failures: no test passed is red" 1 "*" "no test passed" bash "$script" failures "$work/f/nopass.json"
run_case "failures: a missing file is red" 1 "*" "::error::" bash "$script" failures "$work/f/absent.json"
run_case "failures: no file is usage" 2 "*" "" bash "$script" failures

# A jq that fails on the Nth call whose program holds JQ_FAIL_MATCH, and
# passes every other call to the real jq, so a parse failure must reach an
# ::error:: line rather than end the job silently.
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
rm -f "$work/jq-calls"
run_case "failures: a jq failure on the failing tests is red with an error line" 1 "*" "::error::" \
  env PATH="$work/jqshim:$PATH" JQ_FAIL_MATCH='$tested' bash "$script" failures "$work/f/one.json"

# --- the two-release line in a PR body (D6) ---
b="$work/b"
mkdir -p "$b"
printf 'Prose.\nTwo-release change: 000082\n' >"$b/one"
printf 'Two-release change: 000082, 000083\n' >"$b/two"
printf 'Two-release change: 82\n' >"$b/short"
printf 'Prose.\r\nTwo-release change: 000082\r\nMore prose.\r\n' >"$b/crlf"
printf '   Two-release change: 000082\n' >"$b/indented"
printf 'This is not a Two-release change: 000082\n' >"$b/midline"
# The PR template's own Migration line, read from the template: it names the
# phrase but does not start with it, so it must not count (TYRE-508, D6).
tr -d '\r' <"$here/../.github/pull_request_template.md" | grep -F -- '**Migration:**' >"$b/template"
[ -s "$b/template" ] || { echo "FAIL: setup: the PR template has no Migration line, so its case would prove nothing"; exit 1; }
: >"$b/empty"

run_case "escape: the line names the one added migration" 0 "*" "" bash "$script" escape "$b/one" 000082
run_case "escape: two named, comma separated" 0 "*" "" bash "$script" escape "$b/two" 000082 000083
run_case "escape: one of two named" 1 "*" "000083" bash "$script" escape "$b/one" 000082 000083
run_case "escape: numbers compare as numbers" 0 "*" "" bash "$script" escape "$b/short" 000082
run_case "escape: a CR LF body" 0 "*" "" bash "$script" escape "$b/crlf" 000082
run_case "escape: leading spaces are allowed" 0 "*" "" bash "$script" escape "$b/indented" 000082
run_case "escape: the phrase mid-line is not the line" 1 "*" "000082" bash "$script" escape "$b/midline" 000082
run_case "escape: the PR template's own Migration line is not the line" 1 "*" "000082" bash "$script" escape "$b/template" 000082
run_case "escape: an empty body" 1 "*" "000082" bash "$script" escape "$b/empty" 000082
run_case "escape: no number is usage" 2 "*" "" bash "$script" escape "$b/one"

# A ticket key or PR number on the line must not excuse a migration
# (TYRE-508, D6).
printf 'Two-release change: 000083, see TYRE-82\n' >"$b/ticket"
printf 'Two-release change: 000083 (PR #82)\n' >"$b/prnum"
printf 'Two-release change: 000083, column dropped in 82 rows\n' >"$b/prose"
printf 'Two-release change: 18446744073709551698\n' >"$b/wrap"
printf 'Two-release change: 000082.\n' >"$b/stop"
printf 'Two-release change:000082\n' >"$b/nospace"
printf 'Two-release change: 000082 000083\n' >"$b/spaced"
printf 'Two-release change:\n' >"$b/bare"
run_case "escape: a ticket key on the line names nothing" 1 "*" "000082" bash "$script" escape "$b/ticket" 000082
run_case "escape: a PR number on the line names nothing" 1 "*" "000082" bash "$script" escape "$b/prnum" 000082
run_case "escape: a number in prose after the list names nothing" 1 "*" "000082" bash "$script" escape "$b/prose" 000082
run_case "escape: a number past 64 bits does not wrap onto a migration" 1 "*" "000082" bash "$script" escape "$b/wrap" 000082
run_case "escape: a full stop after the list is allowed" 0 "*" "" bash "$script" escape "$b/stop" 000082
run_case "escape: no space after the colon is allowed" 0 "*" "" bash "$script" escape "$b/nospace" 000082
run_case "escape: a list separated by spaces" 0 "*" "" bash "$script" escape "$b/spaced" 000082 000083
run_case "escape: the phrase with no list" 1 "*" "000082" bash "$script" escape "$b/bare" 000082

# A line names migrations only when nothing but numbers, comma or space
# separators and a full stop after the last follows its colon. Any other line
# names nothing, not even the list it starts with, so a number that opens the
# next sentence or clause cannot join the list (TYRE-508, D6).
printf 'Two-release change: 000083. 82 rows are rewritten.\n' >"$b/stopprose"
printf 'Two-release change: 000083, 82 rows rewritten\n' >"$b/commaprose"
printf 'Two-release change: 000082,000083\n' >"$b/tight"
printf 'Two-release change: 000082 , 000083. \n' >"$b/loose"
printf 'Two-release change: 000082. 000083\n' >"$b/midstop"
run_case "escape: a sentence after the full stop names nothing" 1 "not named: 000082 000083" "" bash "$script" escape "$b/stopprose" 000082 000083
run_case "escape: a clause after a comma names nothing" 1 "not named: 000082 000083" "" bash "$script" escape "$b/commaprose" 000082 000083
run_case "escape: a ticket key leaves the list unnamed too" 1 "not named: 000083" "" bash "$script" escape "$b/ticket" 000083
run_case "escape: a PR number leaves the list unnamed too" 1 "not named: 000083" "" bash "$script" escape "$b/prnum" 000083
run_case "escape: prose after the list leaves it unnamed too" 1 "not named: 000083" "" bash "$script" escape "$b/prose" 000083
run_case "escape: a comma with no space separates" 0 "" "" bash "$script" escape "$b/tight" 000082 000083
run_case "escape: spaces round a comma and after the full stop are allowed" 0 "" "" bash "$script" escape "$b/loose" 000082 000083
# A number set as markdown code is still the number the author wrote, so the
# backticks are dropped before the list is read (TYRE-508, D6).
printf 'Two-release change: `000082`, `000083`\n' >"$b/code"
printf 'Two-release change: `000082, 000083`.\n' >"$b/codelist"
printf 'Two-release change: `000083, see TYRE-82`\n' >"$b/codeprose"
run_case "escape: numbers set as code are named" 0 "" "" bash "$script" escape "$b/code" 000082 000083
run_case "escape: a list set as one code span is named" 0 "" "" bash "$script" escape "$b/codelist" 000082 000083
run_case "escape: prose set as code names nothing" 1 "not named: 000083" "" bash "$script" escape "$b/codeprose" 000083
# The PR template sets the phrase as code, so a line copied from it starts
# with a backtick.
printf '`Two-release change:` 000082\n' >"$b/codephrase"
printf '`Two-release change: 000082`\n' >"$b/codeline"
run_case "escape: the phrase set as code, as the template writes it" 0 "" "" bash "$script" escape "$b/codephrase" 000082
run_case "escape: the whole line set as code" 0 "" "" bash "$script" escape "$b/codeline" 000082
# Whether a regex space class takes a non-breaking space depends on the
# locale, so only a space or tab separates, the same on every runner.
printf 'Two-release change: 000082,\xc2\xa0000083\n' >"$b/nbsp"
printf 'Two-release change:\t000082\t000083\n' >"$b/tabs"
run_case "escape: a non-breaking space names nothing" 1 "not named: 000082 000083" "" bash "$script" escape "$b/nbsp" 000082 000083
run_case "escape: tabs separate" 0 "" "" bash "$script" escape "$b/tabs" 000082 000083
printf 'Prose.\nTwo-release change: 000082, 000083' >"$b/noeol"
run_case "escape: a last line with no newline is read" 0 "" "" bash "$script" escape "$b/noeol" 000082 000083
run_case "escape: a full stop before the last number names nothing" 1 "not named: 000082 000083" "" bash "$script" escape "$b/midstop" 000082 000083

# --- the run, its passes and its verdict (D3 to D6) ---
# docker, psql and python3 only log what they are asked; docker's answers come
# from files the case writes. `calls` is the one log docker and psql share, so
# the order of resets, old migrations, base and merge migrations is readable.
cat >"$work/bin/docker" <<'EOF'
#!/usr/bin/env bash
echo "$*" >>"$STUB_DIR/docker-calls"
echo "docker $*" >>"$STUB_DIR/calls"
counter() { # NAME: the next number of a run kind
  local n=$(( $(cat "$STUB_DIR/$1" 2>/dev/null || echo 0) + 1 ))
  echo "$n" >"$STUB_DIR/$1"
  echo "$n"
}
case "$1" in
  build) exit "$(cat "$STUB_DIR/build-exit" 2>/dev/null || echo 0)" ;;
  logs | rm) exit 0 ;;
  inspect)
    # The last API container's state: api-<n>.running, else running.
    n=$(cat "$STUB_DIR/api-runs" 2>/dev/null || echo 0)
    [ ! -f "$STUB_DIR/api-$n.inspect-exit" ] || exit "$(cat "$STUB_DIR/api-$n.inspect-exit")"
    if [ -f "$STUB_DIR/api-$n.running" ]; then cat "$STUB_DIR/api-$n.running"; else echo true; fi
    exit 0 ;;
  run)
    if [[ " $* " == *" -d "* ]]; then
      echo "$*" >>"$STUB_DIR/api-calls"
      n=$(counter api-runs)
      rm -f "$STUB_DIR/curl-calls" "$STUB_DIR/readyz.code" "$STUB_DIR/readyz.body"
      img=$(printf '%s\n' "$@" | grep '^mc-api:' | head -1)
      sha=${img#mc-api:}
      if [ -f "$STUB_DIR/api-$n.code" ]; then
        cp "$STUB_DIR/api-$n.code" "$STUB_DIR/readyz.code"
        [ ! -f "$STUB_DIR/api-$n.body" ] || sed "s/@SHA@/$sha/" "$STUB_DIR/api-$n.body" >"$STUB_DIR/readyz.body"
      else
        echo 200 >"$STUB_DIR/readyz.code"
        printf '{"status":"ready","sha":"%s","revision":"","schemaVersion":9,"schemaDirty":false,"schemaHead":1}' "$sha" >"$STUB_DIR/readyz.body"
      fi
      echo "c$n"
      exit 0
    elif [[ "$*" == *"/migrations:ro"* ]]; then
      folder=$(printf '%s\n' "$@" | grep ':/migrations:ro$' | sed 's/:\/migrations:ro$//')
      echo "$folder" >>"$STUB_DIR/migrated"
      if [ -f "$STUB_DIR/migrate-fail" ] && [[ "$folder" == *"$(cat "$STUB_DIR/migrate-fail")" ]]; then exit 1; fi
      exit 0
    elif [[ " $* " == *" go test "* ]]; then
      n=$(counter go-runs)
      cat "$STUB_DIR/go-$n.json"
      exit "$(cat "$STUB_DIR/go-$n.exit" 2>/dev/null || echo 0)"
    fi ;;
esac
echo "unexpected docker call: $*" >>"$STUB_DIR/bad-call"
exit 3
EOF
cat >"$work/bin/psql" <<'EOF'
#!/usr/bin/env bash
echo "$*" >>"$STUB_DIR/psql-calls"
echo "psql $*" >>"$STUB_DIR/calls"
EOF
cat >"$work/bin/python3" <<'EOF'
#!/usr/bin/env bash
echo "$PWD $*" >>"$STUB_DIR/python-calls"
EOF
chmod +x "$work/bin/docker" "$work/bin/psql" "$work/bin/python3"
for c in docker psql python3 gh curl; do
  [ "$(command -v "$c")" = "$work/bin/$c" ] \
    || { echo "FAIL: $c on PATH is '$(command -v "$c")', not the stub, so no check case can run"; exit 1; }
done

# c1 <- c2 <- merge(c2, c3): the merge ref's first parent is the base.
repo="$work/repo"
rg() { git -C "$repo" "$@"; }
rput() { mkdir -p "$(dirname "$repo/$1")"; printf '%s\n' "$2" >"$repo/$1"; }
git init -q -b develop "$repo"
rput db/migrations/000001_a.up.sql "select 1;"
rput db/migrations/000001_a.down.sql "select 1;"
rput db/seeds/gen_seed_configurations.py "pass"
rput db/seeds/gen_seed_fixture.py "pass"
rput api/Dockerfile "FROM scratch"
rg add -A && rg commit -q -m c1
c1=$(rg rev-parse HEAD)
rput db/migrations/000002_b.up.sql "select 2;"
rput db/migrations/000002_b.down.sql "select 2;"
rg add -A && rg commit -q -m c2
c2=$(rg rev-parse HEAD)
rg checkout -q -b pr
rput db/migrations/000003_c.up.sql "select 3;"
rput db/migrations/000003_c.down.sql "select 3;"
rg add -A && rg commit -q -m c3
c3=$(rg rev-parse HEAD)
rg checkout -q --detach "$c2"
rg merge -q --no-ff -m merge pr

chk_base="" chk_added="" chk_out=""
check_reset() {
  rm -rf "$work"/{calls,docker-calls,api-calls,api-runs,go-runs,migrated,psql-calls,python-calls,gh-calls,bad-call,build-exit,migrate-fail,curl-calls}
  rm -f "$work"/go-* "$work"/api-[0-9]* "$work"/readyz*
  chk_base=$c2 chk_added=000003
  old_shas_fixture
  # main's one run is c1 with the production job passing, before the floor.
  gh_answer "$runs_path" "{\"workflow_runs\":[{\"id\":21,\"head_sha\":\"$c1\"}]}"
  gh_answer "$(jobs_path 21)" "$(job_json success)"
  gh_answer "repos/o/r/compare/$floor...$c1" '{"status":"behind"}'
  gh_answer repos/o/r/pulls/7 '{"body":"Some prose."}'
  { ev pass p TestA; ev pass p TestB; ev pass p; } | tee "$work/go-1.json" "$work/go-2.json" >"$work/go-3.json"
}
# prod: production is past the floor, so c2's image is checked first, then c1's.
prod() { gh_answer "repos/o/r/compare/$floor...$c1" '{"status":"ahead"}'; }
esc() { gh_answer repos/o/r/pulls/7 '{"body":"Two-release change: 000003"}'; }
go_fail() { # N then the events
  local n=$1
  shift
  printf '%s' "$*" >"$work/go-$n.json"
  echo 1 >"$work/go-$n.exit"
}
check_case() { # NAME WANT_EXIT FRAGMENT
  local name=$1 want=$2 frag=$3 got why="" rt
  rm -f "$work/bad-call"
  rt=$(mktemp -d "$work/rt.XXXXXX")
  chk_out=$(cd "$repo" && env REPO=o/r PR_NUMBER=7 BASE_SHA="$chk_base" ADDED="$chk_added" \
    MIGRATE_IMAGE=migrate/migrate:v0@sha256:0 RUNNER_TEMP="$rt" MC_READY_TIMEOUT=1 MC_POLL_SECONDS=0 \
    bash "$script" check 2>&1)
  got=$?
  if [ -e "$work/bad-call" ]; then
    why="stub: $(cat "$work/bad-call")"
  elif [ "$got" -ne "$want" ]; then
    why="exit $got, wanted $want"
  elif [ -n "$frag" ] && [[ "$chk_out" != *"$frag"* ]]; then
    why="no '$frag' in the output"
  fi
  if [ -n "$why" ]; then
    echo "FAIL: $name ($why)"
    printf '%s\n' "$chk_out" | sed 's/^/    /'
    fails=$((fails + 1))
  else
    echo "ok: $name"
  fi
}
# The checks after a case, each its own line of output.
expect() { # NAME CONDITION-RESULT(0 holds)
  if [ "$2" -eq 0 ]; then echo "ok:   $1"; else echo "FAIL: $1"; printf '%s\n' "$chk_out" | sed 's/^/    /'; fails=$((fails + 1)); fi
}
out_has() { [[ "$chk_out" == *"$1"* ]]; }
file_has() { grep -qF -- "$2" "$work/$1" 2>/dev/null; } # FILE TEXT
order() { # resets, old, base and merge migrations in the order they ran
  local line words=""
  while IFS= read -r line; do
    if [[ "$line" == psql\ *"DROP ROLE"* ]]; then words+="reset "
    elif [[ "$line" == "docker run"*"/migrations:ro"* ]]; then
      case "$line" in
        *"/old-"*) words+="old " ;;
        *"/base/"*) words+="base " ;;
        *) words+="merge " ;;
      esac
    fi
  done <"$work/calls"
  printf '%s' "${words% }"
}

check_reset
check_case "check: the base commit's image takes one pass, and a clean run passes" 0 "checking"
expect "order is reset, old, merge" "$([ "$(order)" = "reset old merge" ]; echo $?)"
expect "the label is staging" "$(out_has "(staging)"; echo $?)"
expect "the PR body was not read" "$(! file_has gh-calls repos/o/r/pulls/7; echo $?)"
expect "the build carries the sha and head" "$({ file_has docker-calls "BUILD_SHA=$c2" && file_has docker-calls "SCHEMA_HEAD=2"; }; echo $?)"
gotest=$(grep ' go test ' "$work/docker-calls" || true)
expect "go test runs without vet, with the tags and the skip list" "$([[ "$gotest" == *"-vet=off"* && "$gotest" == *"-count=1"* && "$gotest" == *"-tags devheader"* && "$gotest" == *"-json"* && "$gotest" == *"TestEveryTYCodeRaisedInSchemaIsRegistered|TestEnumMirrorsMatchTheLiveSchema"* ]]; echo $?)"
expect "go test gets the three TEST_ URLs" "$([[ "$gotest" == *"-e TEST_DATABASE_URL=postgres://app_login:ci@localhost:5433/tyre?sslmode=disable"* \
  && "$gotest" == *"-e TEST_ADMIN_DATABASE_URL=postgres://postgres:postgres@localhost:5433/tyre?sslmode=disable"* \
  && "$gotest" == *"-e TEST_JOB_DATABASE_URL=postgres://app_job:ci@localhost:5433/tyre?sslmode=disable"* ]]; echo $?)"
expect "the API gets its URL, port and the two placeholders" "$({ file_has api-calls "-e DATABASE_URL=postgres://app_login:ci@localhost:5433/tyre?sslmode=disable" \
  && file_has api-calls "-e PORT=18080" \
  && file_has api-calls "-e PHOTO_STORE_URL=https://photos.migration-check.invalid/photos" \
  && file_has api-calls "-e AZURE_CLIENT_ID=00000000-0000-0000-0000-000000000000"; }; echo $?)"
expect "the old seeds load, configurations then fixture" "$({ file_has psql-calls "old-$c2/db/seeds/002_seed_configurations.sql" && file_has psql-calls "old-$c2/db/seeds/003_seed_fixture.sql"; }; echo $?)"
expect "both generators run in the old seeds folder" "$({ file_has python-calls "old-$c2/db/seeds gen_seed_configurations.py" && file_has python-calls "old-$c2/db/seeds gen_seed_fixture.py"; }; echo $?)"

check_reset; prod
check_case "check: past the floor, the base commit's image first, then production's with a baseline pass" 0 "(production)"
expect "order is one pass for the base commit, a baseline and a merge pass for production" "$([ "$(order)" = "reset old merge reset old base reset old merge" ]; echo $?)"
expect "production's image is built from its own head" "$({ file_has docker-calls "BUILD_SHA=$c1" && file_has docker-calls "SCHEMA_HEAD=1"; }; echo $?)"
expect "the PR body was not read" "$(! file_has gh-calls repos/o/r/pulls/7; echo $?)"

check_reset
gh_answer "$runs_path" "{\"workflow_runs\":[{\"id\":21,\"head_sha\":\"$c2\"}]}"
gh_answer "repos/o/r/compare/$floor...$c2" '{"status":"ahead"}'
check_case "check: production on the base commit is checked once" 0 "(staging and production)"
expect "order is reset, old, merge" "$([ "$(order)" = "reset old merge" ]; echo $?)"

check_reset; go_fail 1 "$(ev pass p TestA; ev fail p TestB; ev fail p)"
check_case "check: a test failing on the base commit's image fails the PR" 1 "::error::"
expect "it names the test and the line to add" "$({ out_has "p TestB" && out_has "Two-release change: 000003"; }; echo $?)"
expect "it does not claim the test passed on a base" "$(! out_has "passed on the base"; echo $?)"
expect "the PR body was read" "$(file_has gh-calls repos/o/r/pulls/7; echo $?)"
check_reset; go_fail 1 "$(ev pass p TestA; ev fail p TestB; ev fail p)"; esc
check_case "check: the two-release line turns that failure into a warning" 0 "two-release"
expect "no ::error:: line" "$(! out_has "::error::"; echo $?)"
check_reset; go_fail 1 "$(ev pass p TestA; ev fail p TestB; ev fail p)"; gh_drop repos/o/r/pulls/7
check_case "check: a failed body read is red" 1 "::error::"

check_reset; prod
go_fail 2 "$(ev pass p TestA; ev fail p TestB; ev fail p)"
go_fail 3 "$(ev pass p TestA; ev fail p TestB; ev fail p)"
check_case "check: a failure on both of production's passes is a warning naming the base's migrations" 0 "000002"
expect "a warning names the test" "$({ out_has "::warning::" && out_has "p TestB"; }; echo $?)"
expect "the PR body was not read" "$(! file_has gh-calls repos/o/r/pulls/7; echo $?)"
check_reset; prod
go_fail 3 "$(ev pass p TestA; ev fail p TestB; ev fail p)"
check_case "check: a test failing on production's image only on this PR's schema fails the PR" 1 "passed on the base branch's schema"
expect "an error names the test" "$({ out_has "::error::" && out_has "p TestB"; }; echo $?)"
expect "the PR body was read" "$(file_has gh-calls repos/o/r/pulls/7; echo $?)"
check_reset; prod
go_fail 2 "$(ev pass r TestZ; ev fail p)"
go_fail 3 "$(ev pass r TestZ; ev fail p TestB; ev fail p)"
check_case "check: a test in a package that failed bare on the base is a warning" 0 "::warning::"
expect "it does not say the test passed on the base" "$(! out_has "passed on the base"; echo $?)"
expect "no ::error:: line" "$(! out_has "::error::"; echo $?)"
expect "the PR body was not read" "$(! file_has gh-calls repos/o/r/pulls/7; echo $?)"

check_reset
printf '{"status":"ready","sha":"@SHA@","revision":"","schemaVersion":83,"schemaDirty":true,"schemaHead":1}' >"$work/api-1.body"; echo 200 >"$work/api-1.code"
check_case "check: the base commit's image not ready on this PR's schema fails the PR" 1 "did not answer ready"
check_reset; esc
printf '{"status":"ready","sha":"@SHA@","revision":"","schemaVersion":83,"schemaDirty":true,"schemaHead":1}' >"$work/api-1.body"; echo 200 >"$work/api-1.code"
check_case "check: not ready, with the two-release line, is a warning" 0 "::warning::"
expect "no ::error:: line" "$(! out_has "::error::"; echo $?)"
check_reset; prod
for n in 2 3; do
  printf '{"status":"ready","sha":"@SHA@","revision":"","schemaVersion":83,"schemaDirty":true,"schemaHead":1}' >"$work/api-$n.body"; echo 200 >"$work/api-$n.code"
done
check_case "check: production's image not ready on both of its schemas is a warning" 0 "::warning::"
expect "no ::error:: line" "$(! out_has "::error::"; echo $?)"
expect "the PR body was not read" "$(! file_has gh-calls repos/o/r/pulls/7; echo $?)"

# An image that exits before it answers is the job's own setup, unless the PR
# stops app_login connecting, and neither a two-release line nor a baseline
# excuses it (D4, D6).
exited() { echo 000 >"$work/api-$1.code"; echo false >"$work/api-$1.running"; } # N
check_reset; esc; exited 1
check_case "check: the base commit's image that exits before answering is red, whatever the body says" 1 "exited before answering"
expect "the PR body was not read" "$(! file_has gh-calls repos/o/r/pulls/7; echo $?)"
expect "no two-release advice" "$(! out_has "Two-release change: 000003"; echo $?)"
check_reset; prod; exited 2; exited 3
check_case "check: production's image that exits before answering on the baseline is red, not a warning" 1 "exited before answering"
expect "no baseline warning" "$(! out_has "not this PR's"; echo $?)"
expect "the merge pass did not run" "$([ "$(order)" = "reset old merge reset old base" ]; echo $?)"
check_reset; prod; exited 3
check_case "check: production's image that exits only on the merge pass is red" 1 "exited before answering"
expect "it names a schema that stops app_login connecting as a cause" "$(out_has "app_login"; echo $?)"
check_reset; echo 000 >"$work/api-1.code"; echo 1 >"$work/api-1.inspect-exit"
check_case "check: an API container whose state cannot be read is red" 1 "exited before answering"

check_reset; esc; echo "repo/db/migrations" >"$work/migrate-fail"
check_case "check: a migration that fails is red, and no body is read" 1 "::error::"
expect "the PR body was not read" "$(! file_has gh-calls repos/o/r/pulls/7; echo $?)"
check_reset; esc; echo 1 >"$work/build-exit"
check_case "check: a build that fails is red, and no body is read" 1 "::error::"
expect "the PR body was not read" "$(! file_has gh-calls repos/o/r/pulls/7; echo $?)"
check_reset; esc; echo 1 >"$work/go-1.exit"
check_case "check: go test failing with no failing test named is red, and no body is read" 1 "no failing test"
expect "the PR body was not read" "$(! file_has gh-calls repos/o/r/pulls/7; echo $?)"
check_reset
gh_answer "$runs_path" "{\"workflow_runs\":[{\"id\":21,\"head_sha\":\"$c3\"}]}"
gh_answer "repos/o/r/compare/$floor...$c3" '{"status":"ahead"}'
check_case "check: production's image ahead of the base is red" 1 "update the branch"
check_reset; gh_drop "$(jobs_path 21)"
check_case "check: a failed production lookup is red" 1 "::error::"
check_reset; chk_base=$c1
check_case "check: a checkout that is not the merge of the base is red" 1 "::error::"
# A re-run reuses the event's merge commit and payload, so only a new event
# clears it (spec, lead's call 5).
expect "it names a new push as the remedy" "$(out_has "A new push to the branch starts a new event"; echo $?)"
expect "it does not offer a re-run" "$(! out_has "re-run"; echo $?)"
check_reset; chk_added='000003;x'
check_case "check: an ADDED that is not numbers is red" 1 "::error::"

# migration-head.sh writes its ::error:: on stdout, which a caller that
# captures the head would drop: an old commit with no up file must still
# show it.
noup=$(cd "$repo" && {
  tree=$(printf '100644 blob %s\tDockerfile\n' "$(printf 'FROM scratch\n' | git hash-object -w --stdin)" | git mktree)
  mig=$(printf '100644 blob %s\tnotes.md\n' "$(printf 'notes\n' | git hash-object -w --stdin)" | git mktree)
  dbt=$(printf '040000 tree %s\tmigrations\n' "$mig" | git mktree)
  top=$(printf '040000 tree %s\tapi\n040000 tree %s\tdb\n' "$tree" "$dbt" | git mktree)
  git commit-tree -m noup "$top"
})
check_reset
gh_answer "$runs_path" "{\"workflow_runs\":[{\"id\":21,\"head_sha\":\"$noup\"}]}"
gh_answer "repos/o/r/compare/$floor...$noup" '{"status":"ahead"}'
check_case "check: an old commit whose head cannot be read is red with migration-head's own error" 1 "::error::no NNN_*.up.sql"
# The go test results are read twice, so the second read failing must be
# red with its own line too.
check_reset; rm -f "$work/jq-calls"
PATH="$work/jqshim:$PATH" JQ_FAIL_MATCH='Action == "pass"' JQ_FAIL_AFTER=1 \
  check_case "check: a failed second read of the passing tests is red with an error line" 1 "::error::"

[ "$fails" -eq 0 ] || { echo "$fails migration-compat case(s) failed"; exit 1; }
echo "migration-compat: all cases pass"
