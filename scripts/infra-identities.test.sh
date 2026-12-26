#!/usr/bin/env bash
set -uo pipefail
infra="$(cd "$(dirname "$0")/.." && pwd)/infra"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fails=0

role_lists() {
  awk '
    /^resource deployRole / { inrole = 1 }
    inrole && /^}/ { inrole = 0 }
    !inrole { next }
    {
      line = $0
      sub(/\/\/.*/, "", line)
      if (match(line, /(notActions|dataActions|notDataActions|actions):[[:space:]]*\[/)) {
        key = substr(line, RSTART, RLENGTH); sub(/:.*/, "", key); list = key
        line = substr(line, RSTART + RLENGTH)
      }
      if (list == "") next
      while (match(line, /\047[^\047]*\047/)) {
        print list, substr(line, RSTART + 1, RLENGTH - 2)
        line = substr(line, RSTART + RLENGTH)
      }
      if (line ~ /\]/) list = ""
    }
  ' "$1" | tr -d '\r' | LC_ALL=C sort
}
want_role=$(printf 'actions %s\n' '*/read' 'Microsoft.Resources/deployments/*' \
  'Microsoft.App/containerApps/write' 'Microsoft.App/jobs/write' 'Microsoft.App/jobs/start/action' \
  'Microsoft.App/managedEnvironments/join/action' \
  'Microsoft.ManagedIdentity/userAssignedIdentities/assign/action' \
  'Microsoft.DBforPostgreSQL/flexibleServers/start/action' \
  'Microsoft.Web/staticSites/listSecrets/action' | LC_ALL=C sort)
role_is_pinned() { [ "$(role_lists "$1")" = "$want_role" ]; }

if role_is_pinned "$infra/platform.bicep"; then
  echo "ok: the deploy role holds exactly the listed actions"
else
  echo "FAIL: the deploy role does not hold exactly the listed actions:"
  diff <(echo "$want_role") <(role_lists "$infra/platform.bicep")
  fails=$((fails + 1))
fi
sed "s#^\( *\)'Microsoft.App/containerApps/write'.*#&\n\1'Microsoft.App/containerApps/delete'#" \
  "$infra/platform.bicep" >"$work/role-plus.bicep"
grep '^ *'"'"'Microsoft.App/jobs/start/action' -v "$infra/platform.bicep" >"$work/role-minus.bicep"
sed "s#^\( *\)dataActions: \[\]#\1dataActions: [ 'Microsoft.KeyVault/vaults/secrets/getSecret/action' ]#" \
  "$infra/platform.bicep" >"$work/role-data.bicep"
for planted in plus minus data; do
  if cmp -s "$infra/platform.bicep" "$work/role-$planted.bicep"; then
    echo "FAIL: the planted '$planted' change did not take, so its case proves nothing"; fails=$((fails + 1))
  elif role_is_pinned "$work/role-$planted.bicep"; then
    echo "FAIL: a deploy role with the planted '$planted' change passed the pin"; fails=$((fails + 1))
  else
    echo "ok: a deploy role with the planted '$planted' change fails the pin"
  fi
done

names_none_of() { [ -f "$2" ] && ! grep -qE "$1" "$2"; }
template_names_none_of() {
  local names=$1 template=$2 planted=$3 reason=$4
  if names_none_of "$names" "$infra/$template"; then
    echo "ok: $template names none of $names"
  else
    echo "FAIL: infra/$template is missing or names $names: $reason"; fails=$((fails + 1))
  fi
  { cat "$infra/$template"; echo "$planted"; } >"$work/planted-$template"
  if names_none_of "$names" "$work/planted-$template"; then
    echo "FAIL: $template with a planted $planted passed"; fails=$((fails + 1))
  else
    echo "ok: $template with a planted $planted fails"
  fi
}
separate="the API and the migration job never share an identity, because only the job may read the database's admin password, which bypasses RLS"
template_names_none_of 'id-tyre-migrate' app.bicep "name: 'id-tyre-migrate-staging'" "$separate"
template_names_none_of 'id-tyre-api|kv-tyre-api' migrate.bicep "name: 'id-tyre-api-staging'" "$separate"

[ "$fails" -eq 0 ] || { echo "$fails infra-identities case(s) failed"; exit 1; }
echo "infra-identities: all cases pass"
