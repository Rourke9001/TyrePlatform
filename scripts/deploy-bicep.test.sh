#!/usr/bin/env bash
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin"
printf '#!/usr/bin/env bash\necho "$*" >>"%s/calls"\n' "$work" >"$work/bin/az"
chmod +x "$work/bin/az"
export PATH="$work/bin:$PATH"
[ "$(command -v az)" = "$work/bin/az" ] || { echo "FAIL: az on PATH is '$(command -v az)', not the stub"; exit 1; }
fails=0

case_run() {
  local name=$1 want=$2 text=$3 file=$4 want_calls=$5 out got calls
  : >"$work/calls"
  out=$(bash "$here/deploy-bicep.sh" "$file" 2>&1)
  got=$?
  calls=$(cat "$work/calls")
  if [ "$got" -ne "$want" ] || [[ "$out" != *"$text"* ]] || [ "$calls" != "$want_calls" ]; then
    echo "FAIL: $name (exit $got, az was called with '$calls'): $out"; fails=$((fails + 1))
  else
    echo "ok: $name"
  fi
}
installs() { printf 'config set bicep.use_binary_from_path=false\nbicep install --version %s' "$1"; }
url=https://github.com/Azure/bicep/releases/download

printf 'FROM x\nADD --chmod=755 %s/v1.2.3/bicep-linux-x64 /b\n' "$url" >"$work/one"
printf 'FROM x\n' >"$work/none"
printf 'ADD %s/latest/bicep-linux-x64 /b\n' "$url" >"$work/latest"
printf 'ADD %s/v1.2.3/a /a\nADD %s/v1.2.4/b /b\n' "$url" "$url" >"$work/two"
case_run "the release that the Dockerfile names is installed" 0 "" "$work/one" "$(installs v1.2.3)"
case_run "a Dockerfile that names none is refused" 1 "names no single Bicep release" "$work/none" ""
case_run "a name that is no release is refused" 1 "found 'latest'" "$work/latest" ""
case_run "two releases are refused" 1 "found 'v1.2.3 v1.2.4'" "$work/two" ""
own=$(grep -oE 'v[0-9]+\.[0-9]+\.[0-9]+/bicep-linux' "$here/../infra/bicep.Dockerfile")
case_run "the repo's own Dockerfile" 0 "" "$here/../infra/bicep.Dockerfile" "$(installs "${own%/*}")"

[ "$fails" -eq 0 ] || { echo "$fails deploy-bicep case(s) failed"; exit 1; }
echo "deploy-bicep: all cases pass"
