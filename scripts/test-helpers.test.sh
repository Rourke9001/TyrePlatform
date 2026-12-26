#!/usr/bin/env bash
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
. "$here/test-helpers.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/other"
fails=0

stub() { local file=$1; printf '#!/usr/bin/env bash\n' >"$file"; chmod +x "$file"; }
stub "$work/bin/az"
stub "$work/bin/gh"
stub "$work/other/az"

check() {
  local label=$1 want_exit=$2 want_out=$3 path=$4 out got
  shift 4
  out=$(PATH="$path"; require_stubs_on_path "$work/bin" "$@"; echo "the cases ran")
  got=$?
  if [ "$got" -eq "$want_exit" ] && [[ "$out" == $want_out ]]; then echo "ok: $label"; else
    echo "FAIL: $label (exit $got, wanted $want_exit): $out"; fails=$((fails + 1)); fi
}
check "each name runs its stub" 0 "the cases ran" "$work/bin:$PATH" az gh
check "a name with no stub ends the test and is named" 1 "FAIL: no-such-tool on PATH is ''*" "$work/bin:$PATH" az no-such-tool
check "a stub behind another program of its name ends the test" 1 "FAIL: az on PATH is '$work/other/az'*" "$work/other:$work/bin:$PATH" gh az

stub_clock "$work/bin" "$work/answers"
clock_reads() {
  local label=$1 want=$2 got
  got=$("$work/bin/date" +%s)
  if [ "$got" = "$want" ]; then echo "ok: $label"; else
    echo "FAIL: $label (read '$got', wanted '$want')"; fails=$((fails + 1)); fi
}
clock_reads "the clock starts far from 0, so a wait that leaves out the time it began fails its test" 1000000
echo 3 >"$work/answers"
clock_reads "the clock moves on by the number in its file" 1000003
if "$work/bin/date" -u 2>/dev/null; then
  echo "FAIL: the clock answered a call that is not date +%s"; fails=$((fails + 1))
else
  echo "ok: the clock refuses a call that is not date +%s"
fi

[ "$fails" -eq 0 ] || { echo "$fails test-helpers case(s) failed"; exit 1; }
echo "test-helpers: all cases pass"
