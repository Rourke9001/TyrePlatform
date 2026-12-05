#!/usr/bin/env bash
# Cases for scripts/pipeline-gate-log.sh (TYRE-498): the verdict line, the red
# tail, the cleared make environment and every refusal, direct and through make.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
script="$here/pipeline-gate-log.sh"
work=$(cd "$(mktemp -d)" && pwd)
trap 'rm -rf "$work"' EXIT
fails=0
usage="usage: make pipeline-lint-log LOG=<log> | make pipeline-test-log LOG=<log>"

fail() { echo "FAIL: $1"; fails=$((fails + 1)); }

# run_case <label> <log> <command...>: sets out, rc.
run_case() {
  out=$(bash "$script" "$2" "${@:3}" 2>"$work/err")
  rc=$?
}

log="$work/g.log"
run_case green "$log" echo noise
want="gate log $log: exit 0"
if [ "$rc" -eq 0 ] && [ "$out" = "$want" ] && [ "$(head -n 1 "$log")" = noise ] && [ "$(tail -n 1 "$log")" = "$want" ]; then
  echo "PASS: green"; else fail "green: rc=$rc out=$out"; fi

log="$work/r.log"
run_case red "$log" bash -c 'seq 1 100; exit 3'
want=$(printf 'gate log %s: exit 3, last 40 lines:\n%s' "$log" "$(seq 61 100)")
if [ "$rc" -eq 3 ] && [ "$out" = "$want" ] \
  && [ "$(printf '%s\n' "$(seq 1 100)" "gate log $log: exit 3")" = "$(cat "$log")" ]; then
  echo "PASS: red tail"; else fail "red tail: rc=$rc out=$out"; fi

log="$work/s.log"
run_case short "$log" bash -c 'echo one; exit 1'
want=$(printf 'gate log %s: exit 1, last 40 lines:\none' "$log")
if [ "$rc" -eq 1 ] && [ "$out" = "$want" ]; then echo "PASS: red short log"; else fail "red short log: rc=$rc out=$out"; fi

log="$work/e.log"
run_case stderr "$log" bash -c 'echo err >&2; exit 4'
if [ "$rc" -eq 4 ] && grep -qx err "$log"; then echo "PASS: stderr captured"; else fail "stderr captured: rc=$rc"; fi

mkdir -p "$work/a b"
log="$work/a b/g.log"
run_case space "$log" echo noise
if [ "$rc" -eq 0 ] && [ "$out" = "gate log $log: exit 0" ]; then echo "PASS: space in path"; else fail "space in path: rc=$rc out=$out"; fi

log="$work/c.log"
out=$(LOG=outer MAKEFLAGS=' LOG=outer' MAKELEVEL=1 VITEST_MAX_WORKERS=4 bash "$script" "$log" \
  bash -c 'echo "LOG=${LOG-unset} MAKEFLAGS=${MAKEFLAGS-unset} MAKELEVEL=${MAKELEVEL-unset} V=${VITEST_MAX_WORKERS-unset}"' 2>&1)
if [ "$(head -n 1 "$log")" = "LOG=unset MAKEFLAGS=unset MAKELEVEL=unset V=4" ]; then
  echo "PASS: outer make cleared"; else fail "outer make cleared: $(head -n 1 "$log")"; fi

log="$work/n.log"
run_case nonl "$log" bash -c 'printf x; exit 2'
if [ "$rc" -eq 2 ] && [ "$(tail -n 1 "$log")" = "gate log $log: exit 2" ] && [ "$(head -n 1 "$log")" = x ]; then
  echo "PASS: no trailing newline"; else fail "no trailing newline: $(cat "$log")"; fi

refused() {
  local label=$1 err; shift
  err=$(bash "$script" "$@" 2>&1 >/dev/null)
  local code=$?
  if [ "$code" -ne 2 ] || [ "$err" != "$usage" ] || [ -e "$work/ran" ]; then
    fail "refused $label: exit $code: $err"
  else
    echo "PASS: refused $label"
  fi
}
refused "no argument"
refused "a log and no command" "$work/x.log"
if [ -e "$work/x.log" ]; then fail "a log and no command created its log"; else echo "PASS: a log and no command created no log"; fi
refused "an empty log path" "" touch "$work/ran"
refused "a missing directory" "$work/no-such-dir/x.log" touch "$work/ran"
if [ -e "$work/no-such-dir" ]; then fail "missing directory was created"; else echo "PASS: nothing created"; fi
mkdir "$work/adir"
refused "a directory as log" "$work/adir" touch "$work/ran"

# Through make, as the lead types it, under the cleared environment. A value
# names a missing directory, so the refusal comes before any lint or test.
make_refused() {
  local target=$1 label=$2 out code; shift 2
  out=$(env -u LOG -u PLAN -u MAKEFLAGS -u MFLAGS -u MAKELEVEL timeout 10 make -s -C "$here/.." "$target" "$@" 2>&1)
  code=$?
  if [ "$code" -eq 0 ] || [[ "$out" == *INJECTED* ]] || [[ "$out" != *"$usage"* ]] || [ -e "$here/../no-such-dir" ]; then
    fail "make $target did not refuse $label: $out"
  else
    echo "PASS: make $target refused $label"
  fi
}
for t in pipeline-lint-log pipeline-test-log; do
  make_refused "$t" "no LOG"
  make_refused "$t" "an empty LOG" LOG=
  make_refused "$t" "a shell suffix" 'LOG=no-such-dir/x;echo INJECTED'
  make_refused "$t" "a make function" 'LOG=no-such-dir/x$(shell echo INJECTED >&2)'
done

# A LOG the caller's shell exports, with no LOG= typed, never reaches the
# recipe: the refusal fires and the file it names keeps its bytes (TYRE-498).
# The gate's make is a stub, first shown to resolve inside a recipe, so a case
# that reached the gate starts no real lint or test.
real_make=$(command -v make)
mkdir "$work/bin" "$work/probe"
cat >"$work/bin/make" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >>"$work/stub-ran"
EOF
chmod +x "$work/bin/make"
printf 'SHELL := /bin/bash\nprobe:\n\t@env make stub-probe\n' >"$work/probe/Makefile"
PATH="$work/bin:$PATH" timeout 10 "$real_make" -s -C "$work/probe" probe >/dev/null 2>&1
if [ "$(cat "$work/stub-ran" 2>/dev/null)" != stub-probe ]; then
  fail "the stub make does not resolve inside a recipe, so the inherited LOG cases did not run"
else
  rm -f "$work/stub-ran"
  for t in pipeline-lint-log pipeline-test-log; do
    printf 'keep me\n' >"$work/canary.log"
    out=$(env -u PLAN -u MAKEFLAGS -u MFLAGS -u MAKELEVEL LOG="$work/canary.log" PATH="$work/bin:$PATH" \
      timeout 10 "$real_make" -s -C "$here/.." "$t" 2>&1)
    code=$?
    if [ "$code" -eq 0 ] || [[ "$out" != *"$usage"* ]] || [ "$(cat "$work/canary.log")" != "keep me" ] || [ -e "$work/stub-ran" ]; then
      fail "make $t used an inherited LOG: exit $code: $out"
    else
      echo "PASS: make $t refused an inherited LOG"
    fi
  done
fi

# The gate each target runs, read with make -n: the recipe's make is literal,
# so a dry run prints it and starts no lint or test (Makefile, the note on
# pipeline-lint-log), and the log is never created (TYRE-498).
dry() {
  env -u LOG -u PLAN -u MAKEFLAGS -u MFLAGS -u MAKELEVEL timeout 10 make -n -s -C "$here/.." "$1" LOG="$work/dry.log" 2>&1
}
out=$(dry pipeline-lint-log); code=$?
if [ "$code" -eq 0 ] && [[ "$out" == *" make lint" ]] && [ ! -e "$work/dry.log" ]; then
  echo "PASS: pipeline-lint-log runs make lint"; else fail "pipeline-lint-log runs make lint: exit $code: $out"; fi
out=$(dry pipeline-test-log); code=$?
if [ "$code" -eq 0 ] && [[ "$out" == *VITEST_MAX_WORKERS=4\ * ]] && [[ "$out" == *" make test" ]] && [ ! -e "$work/dry.log" ]; then
  echo "PASS: pipeline-test-log runs make test with VITEST_MAX_WORKERS=4"; else fail "pipeline-test-log runs make test: exit $code: $out"; fi

[ "$fails" -eq 0 ] || exit 1
echo "ALL PIPELINE GATE LOG CASES PASSED"
