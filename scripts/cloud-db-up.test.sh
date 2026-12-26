#!/usr/bin/env bash
set -uo pipefail
. "$(dirname "$0")/cloud-test-helpers.sh"

db_stubs() {
  local dir=$1 rec="$1.rec" t
  shift
  rm -rf "$dir" "$rec"
  mkdir -p "$dir" "$rec"
  for t in "$@"; do
    case $t in
      pg_isready)
        cat >"$dir/pg_isready" <<EOF
#!$BASH
printf '%s\n' "\$*" >>"$rec/isready"
n=0
[ -f "$rec/isready.n" ] && read -r n <"$rec/isready.n"
n=\$((n + 1))
printf '%s\n' "\$n" >"$rec/isready.n"
read -ra codes <<<"\${STUB_ISREADY:-0}"
i=\$((n - 1))
[ "\$i" -lt "\${#codes[@]}" ] || i=\$((\${#codes[@]} - 1))
exit "\${codes[\$i]}"
EOF
        ;;
      pg_ctlcluster)
        cat >"$dir/pg_ctlcluster" <<EOF
#!$BASH
printf '%s\n' "\$*" >>"$rec/ctl"
exit "\${STUB_CTL_RC:-0}"
EOF
        ;;
      sleep)
        cat >"$dir/sleep" <<EOF
#!$BASH
printf '%s\n' "\$1" >>"$rec/sleep"
EOF
        ;;
    esac
    chmod +x "$dir/$t"
  done
}
stubs_resolve() {
  local t
  for t in pg_isready pg_ctlcluster sleep; do
    if [ -e "$1/$t" ]; then resolves "$1" "$t" "$1/$t" || return 1; else resolves "$1" "$t" '' || return 1; fi
  done
}
db_case() {
  local label=$1 dir=$2 assigns=()
  shift 2
  while [ "$#" -gt 0 ] && [ "$1" != -- ]; do assigns+=("$1"); shift; done
  shift
  if ! stubs_resolve "$dir"; then
    fail "$label the stubs do not resolve as the case needs, so it did not run"
    return 1
  fi
  out=$(env PATH="$dir" "${assigns[@]}" "$BASH" "$root/scripts/cloud-db-up.sh" "$@" 2>&1)
  rc=$?
  isready=$(cat "$dir.rec/isready" 2>/dev/null)
  ctl=$(cat "$dir.rec/ctl" 2>/dev/null)
  slept=$(cat "$dir.rec/sleep" 2>/dev/null)
  return 0
}
all_half() { [ "$(count_of "$1" '')" -eq "$2" ] && [ "$(count_of "$1" '0.5')" -eq "$2" ]; }

d="$work/db"
db_stubs "$d" pg_isready pg_ctlcluster sleep
if db_case D1 "$d" STUB_ISREADY=0 -- 5499; then
  [ "$rc" -eq 0 ] && [ -z "$ctl" ] && [ -z "$slept" ] && [[ "$isready" == *'-h localhost'* && "$isready" == *'-p 5499'* ]]
  ok $? "D1 a server that answers is left alone"
fi
db_stubs "$d" pg_isready pg_ctlcluster sleep
if db_case D2 "$d" STUB_ISREADY='2 2 0' -- 5499; then
  [ "$rc" -eq 0 ] && [ "$ctl" = '16 main start' ] && all_half "$slept" 2
  ok $? "D2 a stopped cluster is started once and waited for"
fi
db_stubs "$d" pg_isready pg_ctlcluster sleep
if db_case D3 "$d" STUB_ISREADY='1 0' -- 5499; then
  [ "$rc" -eq 0 ] && [ -z "$ctl" ] && all_half "$slept" 1
  ok $? "D3 a server still starting is waited for, never started again"
fi
db_stubs "$d" pg_isready sleep
if db_case D4 "$d" STUB_ISREADY=2 -- 5499; then
  [ "$rc" -eq 1 ] && [[ "$out" == *pg_ctlcluster* && "$out" == *TyrePlatform* ]] && [ -z "$slept" ]
  ok $? "D4 no pg_ctlcluster stops and names it and the environment"
fi
db_stubs "$d" pg_isready pg_ctlcluster sleep
if db_case D5 "$d" STUB_ISREADY=2 STUB_CTL_RC=1 -- 5499; then
  [ "$rc" -eq 1 ] && [[ "$out" == *TyrePlatform* ]] && [ -z "$slept" ]
  ok $? "D5 a failed start stops and names the environment"
fi
db_stubs "$d" pg_isready pg_ctlcluster sleep
if db_case D6 "$d" STUB_ISREADY=2 -- 5499; then
  [ "$rc" -eq 1 ] && [[ "$out" == *TyrePlatform* ]] && [ "$(count_of "$ctl" '')" -eq 1 ] && [ -n "$ctl" ] && all_half "$slept" 60
  ok $? "D6 a server that never answers stops after 30 s of waits"
fi
db_stubs "$d" pg_ctlcluster sleep
if db_case D7 "$d" -- 5499; then
  [ "$rc" -eq 1 ] && [[ "$out" == *pg_isready* && "$out" == *TyrePlatform* ]] && [ -z "$ctl" ] && [ -z "$slept" ]
  ok $? "D7 no pg_isready stops and names it and the environment"
fi
for a in '' 54x '5499 5500'; do
  db_stubs "$d" pg_isready pg_ctlcluster sleep
  read -ra words <<<"$a"
  if db_case D8 "$d" STUB_ISREADY=0 -- "${words[@]}"; then
    [ "$rc" -eq 2 ] && [ -z "$isready" ]
    ok $? "D8 '$a' is a usage error"
  fi
done

finish cloud-db-up
