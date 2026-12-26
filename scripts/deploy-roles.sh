#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "usage: $0 TARGET (staging or prod)" >&2
  exit 2
}

[ "$#" -eq 1 ] || usage
target=$1
case "$target" in staging | prod) ;; *) usage ;; esac
rg=rg-tyre-$target
api_name=id-tyre-api-$target

pointer='(runbook: docs/runbooks/environment-release.md, The platform template)'
failed=0
flag() {
  echo "::error::deploy-roles rule $1: $2 $pointer"
  failed=1
}
cannot_read() {
  flag 5 "$1"
  exit 1
}

ACR_PULL=7f951dda-4ed3-4680-a7ca-43fe172d538d
KV_SECRETS_USER=4633458b-17de-408a-b874-0445c86b69e6
BLOB_CONTRIBUTOR=ba92f5b4-2d11-453d-a403-e96b0029c9fe

if ! work=$(mktemp -d); then cannot_read "cannot make a work folder"; fi
trap 'rm -rf "$work"' EXIT

read_value() {
  local var=$1 what=$2 v
  shift 2
  if ! v=$("$@"); then cannot_read "cannot read $what (az's error is above)"; fi
  v=${v//$'\r'/}
  [ -n "$v" ] || cannot_read "$what came back empty"
  printf -v "$var" '%s' "$v"
}

read_value sub "the subscription id" az account show --query id -o tsv
read_value api "$api_name's principal id" \
  az identity show -g "$rg" -n "$api_name" --query principalId -o tsv
read_value deployer "id-tyre-deploy-$target's principal id" \
  az identity show -g "$rg" -n "id-tyre-deploy-$target" --query principalId -o tsv
if ! mode=$(az keyvault show -g "$rg" -n "kv-tyre-$target" --query properties.enableRbacAuthorization -o tsv); then
  cannot_read "cannot read kv-tyre-$target's authorization mode (az's error is above)"
fi
mode=${mode//$'\r'/}

group="/subscriptions/$sub/resourceGroups/$rg"
vault="$group/providers/Microsoft.KeyVault/vaults/kv-tyre-$target"

expected_rows() {
  printf '%s\t%s\n' \
    "$ACR_PULL" "/subscriptions/$sub/resourceGroups/rg-tyre-staging/providers/Microsoft.ContainerRegistry/registries/crtyrestaging" \
    "$KV_SECRETS_USER" "$group/providers/Microsoft.KeyVault/vaults/kv-tyre-api-$target" \
    "$BLOB_CONTRIBUTOR" "$group/providers/Microsoft.Storage/storageAccounts/sttyre$target/blobServices/default/containers/photos"
}

role_name() {
  case "${1,,}" in
    "$ACR_PULL") echo AcrPull ;;
    "$KV_SECRETS_USER") echo "Key Vault Secrets User" ;;
    "$BLOB_CONTRIBUTOR") echo "Storage Blob Data Contributor" ;;
    b86a8fe4-44ce-4948-aee5-eccb2c155cd7) echo "Key Vault Secrets Officer" ;;
    8e3af657-a8ff-443c-a75c-2fe8c4bcb635) echo Owner ;;
    b24988ac-6180-42a0-ab88-20f7382dd24c) echo Contributor ;;
    acdd72a7-3385-48ef-bd42-f606fba81ae7) echo Reader ;;
    *) echo "unknown role" ;;
  esac
}

rows_jq='
def need(f; what): (f // "") as $v
  | if ($v | type) == "string" and $v != "" then $v else error("a row without its \(what)") end;
if (.value | type) != "array" then error("no value array") else
  .value[] | [(.id // "-"),
    (need(.properties.roleDefinitionId; "role") | sub(".*/"; "")),
    need(.properties.scope; "scope"),
    need(.properties.principalId; "principal"),
    (.properties.principalType // "unknown")] | @tsv
end'

list_assignments() {
  local scope=$1 filter=$2 out=$3 what=$4 url next docs pages=0
  url="$scope/providers/Microsoft.Authorization/roleAssignments?api-version=2022-04-01"
  [ -z "$filter" ] || url="$url&\$filter=$filter"
  if ! : >"$out"; then cannot_read "cannot write the $what listing to $out"; fi
  while :; do
    pages=$((pages + 1))
    [ "$pages" -le 20 ] || cannot_read "the $what listing runs past 20 pages, and rows not read cannot be proven clean"
    if ! az rest --method get --url "$url" >"$work/body"; then
      cannot_read "cannot read the $what listing (az's error is above)"
    fi
    if ! docs=$(jq -n '[inputs] | length' <"$work/body"); then
      cannot_read "the $what listing is not JSON (jq's error is above)"
    fi
    docs=${docs//$'\r'/}
    [ "$docs" = 1 ] || cannot_read "the $what listing came back as $docs JSON documents, not one, so its rows cannot be proven read"
    if ! jq -r "$rows_jq" <"$work/body" | tr -d '\r' >>"$out"; then
      cannot_read "the $what listing is not a list of role assignments (jq's error is above)"
    fi
    if ! next=$(jq -r '.nextLink // empty' <"$work/body"); then
      cannot_read "cannot read the $what listing's next page"
    fi
    next=${next//$'\r'/}
    [ -n "$next" ] || return 0
    case "$next" in
      https://management.azure.com/*) url=$next ;;
      *) cannot_read "the $what listing's next page is off ARM ($next), so it is not followed" ;;
    esac
  done
}

relation() {
  local s=${1,,} v=${vault,,}
  if [ "$s" = "$v" ]; then
    echo vault
  elif [ "$s" = / ] || [[ "$s" == /providers/microsoft.management/managementgroups/* ]] || [[ "$v" == "$s"/* ]]; then
    echo above
  elif [[ "$s" == "$v"/* ]]; then
    echo below
  else
    echo other
  fi
}

list_assignments "$vault" "atScope()%20and%20assignedTo(%27$api%27)" "$work/reach" "Reach"
list_assignments "$group" "principalId%20eq%20%27$api%27" "$work/whole" "Whole"
list_assignments "$group" "" "$work/all" "All"
list_assignments "$vault" "atScope()" "$work/control" "Control"

# In ARM, atScope() omits scopes below the one asked about and principalId eq
# omits roles held through a group, so each lower scope is asked separately.
declare -A seen=()
scopes=()
while IFS=$'\t' read -r _ _ scope _ _; do
  low=${scope,,}
  [[ "$low" == "${group,,}"/* ]] && [ "$low" != "${vault,,}" ] || continue
  [ -z "${seen[$low]:-}" ] || continue
  seen[$low]=1
  scopes+=("$scope")
done <"$work/all"
union_files=("$work/reach" "$work/whole")
i=0
for scope in "${scopes[@]}"; do
  i=$((i + 1))
  list_assignments "$scope" "atScope()%20and%20assignedTo(%27$api%27)" "$work/scope-$i" "Reach at $scope"
  union_files+=("$work/scope-$i")
done

declare -A union_seen=()
union=()
for f in "${union_files[@]}"; do
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    [ -z "${union_seen[${line,,}]:-}" ] || continue
    union_seen[${line,,}]=1
    union+=("$line")
  done <"$f"
done

declare -A want=() found=()
while IFS=$'\t' read -r guid scope; do
  want["${guid,,}"$'\t'"${scope,,}"]=1
done <<<"$(expected_rows)"

for line in "${union[@]}"; do
  IFS=$'\t' read -r _ guid scope principal ptype <<<"$line"
  name=$(role_name "$guid")
  echo "deploy-roles: $api_name holds $guid ($name) at $scope as $ptype"
  key="${guid,,}"$'\t'"${scope,,}"
  case "$(relation "$scope")" in
    vault | above | below)
      flag 1 "$api_name holds $guid ($name) at $scope, which reaches kv-tyre-$target, whose admin password bypasses RLS. Remove that grant" ;;
    *)
      if [ -n "${want[$key]:-}" ]; then
        found[$key]=1
      else
        flag 2 "$api_name holds $guid ($name) at $scope, outside its expected set. Remove that grant, or add the row to expected_rows in scripts/deploy-roles.sh in its own PR"
      fi ;;
  esac
done

[ "${mode,,}" = true ] \
  || flag 3 "kv-tyre-$target reports enableRbacAuthorization '$mode', not true: under access policies it ignores role assignments, so this check cannot see who reads it. A platform apply restores RBAC mode"

cannot="so this check cannot prove kv-tyre-$target is clean"
has_sub=0 has_deployer=0 has_below=0
while IFS=$'\t' read -r _ _ scope principal _; do
  [ "${scope,,}" != "/subscriptions/${sub,,}" ] || has_sub=1
  [ "$principal" != "$deployer" ] || [ "${scope,,}" != "${group,,}" ] || has_deployer=1
done <"$work/control"
while IFS=$'\t' read -r _ _ scope _ _; do
  [[ "${scope,,}" != "${group,,}"/providers/* ]] || has_below=1
done <"$work/all"
[ "$has_sub" = 1 ] || flag 4 "the Control listing at kv-tyre-$target shows no row at the subscription itself, which an Owner held only through a management group or only as a PIM-eligible assignment leaves without one, $cannot"
[ "$has_deployer" = 1 ] || flag 4 "the Control listing at kv-tyre-$target shows no row of id-tyre-deploy-$target at $rg, $cannot"
[ "$has_below" = 1 ] || flag 4 "the All listing at $rg shows no row on a resource in it, though kv-tyre-$target always has one, $cannot"

while IFS=$'\t' read -r guid scope; do
  key="${guid,,}"$'\t'"${scope,,}"
  [ -z "${found[$key]:-}" ] || continue
  case "$(role_name "$guid")" in
    AcrPull) why="production's deploy identity cannot read rg-tyre-staging, where the registry is" ;;
    "Storage Blob Data Contributor") why="a revision without it answers 503 to every photograph upload and read, and phones keep their photographs; apply platform.bicep, then restart the revision" ;;
    *) why="a revision without it cannot resolve database-url, so the gate fails anyway" ;;
  esac
  echo "::notice::deploy-roles: $api_name has no $(role_name "$guid") row at $scope that this deploy can see; $why"
done <<<"$(expected_rows)"

[ "$failed" = 0 ] || exit 1
echo "deploy-roles: $api_name holds no role that reaches kv-tyre-$target and nothing outside its expected set"
