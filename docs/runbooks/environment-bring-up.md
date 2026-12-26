# Bring up an environment

How to build production from nothing, and how to reset staging's database. Production was brought
up on 20 Oct 2026. `environment-release.md` says who runs what (nearly all of this is the
owner's), and holds the blocks that these steps name.

**Staging from nothing** has never been done with these steps. It needs its registry first,
`crtyrestaging`, which no template makes and production's images also come from. Its GitHub
environment is `staging`, for the branch `develop`, with no reviewer. Its deploy identity needs
`AcrPush`, not `AcrPull`, and its credential is `github-env-staging`.

## Production bring-up

Run **Before anything** in `environment-release.md` first, with `ENV=prod`, in a worktree at the
commit that step 7 will promote.

1. **The containers:** the resource group, the workspace and the budget, with staging's retention
   and alerts. The CLI cannot set a budget's alerts, so staging's budget is read whole and written
   back under the new name, scope and amount:

   ```bash
   az group create -n $RG -l southafricanorth --tags project=tyreplatform env=prod -o none
   ret=$(az monitor log-analytics workspace show -g rg-tyre-staging -n log-tyre-staging --query retentionInDays -o tsv)
   echo "retention=$ret"   # must be non-empty; staging's is 30
   [ -n "$ret" ] && az monitor log-analytics workspace create -g $RG -n log-tyre-$ENV \
     -l southafricanorth --retention-time "$ret" -o none
   sub=$(az account show --query id -o tsv)
   src=""
   for scope in "/subscriptions/$sub/resourceGroups/rg-tyre-staging" "/subscriptions/$sub"; do
     az rest --method get --url "$scope/providers/Microsoft.Consumption/budgets/budget-tyre-staging?api-version=2023-05-01" \
       -o none 2>/dev/null && { src=$scope; break; }
   done
   echo "staging's budget is at: $src"   # must be non-empty
   f=$(cygpath -m "$(mktemp)")
   [ -n "$src" ] && az rest --method get \
     --url "$src/providers/Microsoft.Consumption/budgets/budget-tyre-staging?api-version=2023-05-01" > "$f" && \
   python -c 'import json, sys; \
   b = json.load(open(sys.argv[1]))["properties"]; \
   out = {"properties": {"category": b["category"], "amount": 50, "timeGrain": b["timeGrain"], \
     "timePeriod": {"startDate": sys.argv[2] + "T00:00:00Z", "endDate": b["timePeriod"]["endDate"]}, \
     "notifications": b["notifications"]}}; \
   json.dump(out, open(sys.argv[1], "w")); \
   print("staging amount", b["amount"], "; alerts copied:", ", ".join(sorted(b["notifications"])))' \
     "$f" "$(date -u +%Y-%m-01)" && \
   az rest --method put \
     --url "/subscriptions/$sub/resourceGroups/$RG/providers/Microsoft.Consumption/budgets/budget-tyre-$ENV?api-version=2023-05-01" \
     --body @"$f" -o none
   rm -f "$f"
   az consumption budget show --budget-name budget-tyre-$ENV -g $RG --query "{amount:amount, alerts:notifications}" -o json
   ```

   Expect `amount` 50 and staging's alerts.

2. **The deploy identity and the GitHub environment.** The identity reads nothing outside its own
   group but the registry (ADR-0017). Its role on the group comes with step 3. An empty `--scope`
   would widen a grant, so each value is checked first:

   ```bash
   az identity create -g $RG -n id-tyre-deploy-$ENV -l southafricanorth -o none
   pid=$(az identity show -g $RG -n id-tyre-deploy-$ENV --query principalId -o tsv)
   cid=$(az identity show -g $RG -n id-tyre-deploy-$ENV --query clientId -o tsv)
   acrid=$(az acr show -n crtyrestaging --query id -o tsv)
   echo "pid=$pid cid=$cid acrid=$acrid"   # all three must be non-empty
   [ -n "$pid" ] && [ -n "$acrid" ] && \
     az role assignment create --assignee-object-id "$pid" --assignee-principal-type ServicePrincipal \
       --role AcrPull --scope "$acrid" -o none
   ```

   The next block writes GitHub settings, so it runs in the owner's own terminal. The subject
   starts as staging's does: copy that part from the listing, byte for byte, if it differs from
   the one here. The subject and the GitHub environment say `production`, not `$ENV`:

   ```bash
   az identity federated-credential list -g rg-tyre-staging --identity-name id-tyre-deploy-staging --query "[].{name:name,subject:subject}" -o table
   az identity federated-credential create -g $RG --identity-name id-tyre-deploy-$ENV \
     -n github-env-production --issuer https://token.actions.githubusercontent.com \
     --subject "repo:Rourke9001@92760271/TyrePlatform@1340948199:environment:production" \
     --audiences api://AzureADTokenExchange
   uid=$(gh api users/Rourke9001 --jq .id)
   echo "uid=$uid"   # must be non-empty
   [ -n "$uid" ] && gh api -X PUT repos/Rourke9001/TyrePlatform/environments/production --input - <<JSON
   {"reviewers": [{"type": "User", "id": $uid}],
    "deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}
   JSON
   gh api -X POST repos/Rourke9001/TyrePlatform/environments/production/deployment-branch-policies \
     -f name=main -f type=branch
   gh api repos/Rourke9001/TyrePlatform/environments/production \
     --jq '.protection_rules[] | select(.type == "required_reviewers") | .reviewers[].reviewer.login'
   [ -n "$cid" ] && gh variable set AZURE_CLIENT_ID --env production --body "$cid" -R Rourke9001/TyrePlatform
   gh variable list --env production -R Rourke9001/TyrePlatform
   ```

   Expect `Rourke9001` alone as the reviewer. With no reviewer, production deploys on the push
   alone, so stop there. `AZURE_CLIENT_ID` must be production's: without it the deploy signs in as
   staging's identity and is refused.

3. **The first platform apply.** The vault does not exist yet, so the admin's password is made
   here and stays in this shell for step 4. Azure wants three kinds of character:

   ```bash
   for _ in 1 2 3 4 5; do
     pw=$(python -c 'import secrets; print(secrets.token_urlsafe(32))')
     [[ $pw =~ [[:upper:]] && $pw =~ [[:lower:]] && $pw =~ [[:digit:]] ]] && break
     pw=""
   done
   [ "$ENV" = prod ] || pw=""   # on staging this would change the admin's password
   pwenv=$ENV
   ip=$(curl -s https://api.ipify.org)
   me=$(az ad signed-in-user show --query id -o tsv)
   email=   # type the owner's alert address after the =; never write it in a file
   ```

   Then run step 2 of The platform template. Every line is a Create in `rg-tyre-prod`, apart from
   an Ignore for what steps 1 and 2 made, and the two `AcrPull` assignments on `crtyrestaging`,
   which are Creates in `rg-tyre-staging`. Check these:

   - `psql-tyre-prod` has `backupRetentionDays` 30, `geoRedundantBackup` `Enabled` and a
     `maintenanceWindow` of `Enabled`, 0, 0 and 0. **The geo-redundant backup can never be changed
     without rebuilding the server.**
   - `lock-psql-tyre-prod` and `lock-sttyreprod` are there.

   Run step 3 of The platform template with `unset email` in place of its last line, which would
   throw the password away, and then its step 4.

   The two alert rules read a log table that appears only when the API first writes. Azure turns
   off a rule whose query fails for a week, so reach step 7 within the week, or apply again after
   it.

4. **Store the admin's password:**

   ```bash
   echo "ENV=$ENV KV=$KV pw-length=${#pw}"   # prod, kv-tyre-prod, then a non-zero length
   [ "$ENV" = prod ] && [ "$KV" = "kv-tyre-$ENV" ] && [ -n "$pw" ] && \
     az keyvault secret set --vault-name $KV -n psql-admin-password --value="$pw" -o none && \
     { [ "$(az keyvault secret show --vault-name $KV -n psql-admin-password --query value -o tsv)" = "$pw" ] \
       && echo "admin password stored and matches" && unset pw || echo "stored password differs"; }
   ```

   Expect `admin password stored and matches`. On Forbidden, your new role is not in force yet:
   wait a few minutes and run it again. Keep the `=` in `--value=`, here and below, because a
   password can start with `-`. If the shell is lost before this step, make a new password and
   apply again.

5. **Migrate, then set the two logins' passwords.** The migrations make the logins, so they come
   first: run Each release step 1, then the hand `up` and `version` (When a migrate fails). Then:

   ```bash
   set_login() {  # LOGIN PASSWORD_SECRET CONNECTION_SECRET
     local pw new enc
     pw=$(az keyvault secret show --vault-name $KV -n psql-admin-password --query value -o tsv)
     new=$(python -c 'import secrets; print(secrets.token_urlsafe(32))')
     enc=$(python -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$new")
     [ "$KV" = "kv-tyre-$ENV" ] && [ "$KVAPI" = "kv-tyre-api-$ENV" ] && [ -n "$pw" ] && [ -n "$new" ] && [ -n "$enc" ] && \
       echo "ALTER ROLE $1 PASSWORD :'new';" | \
       docker run --rm -i -e PGPASSWORD="$pw" postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea psql \
         "host=$PG.postgres.database.azure.com dbname=tyre user=tyreadmin sslmode=require" \
         -v ON_ERROR_STOP=1 -v new="$new" -q && \
       az keyvault secret set --vault-name $KV -n "$2" --value="$new" -o none && \
       az keyvault secret set --vault-name $KVAPI -n "$3" \
         --value="postgres://$1:$enc@$PG.postgres.database.azure.com:5432/tyre?sslmode=require" -o none && \
       echo "$1's password and both secrets are set"
   }
   set_login app_login pg-app-login-password database-url
   set_login app_job pg-app-job-password job-database-url
   ```

   Expect the last line of each. If one is missing, run that login again: it makes a new password
   and writes both secrets. Then run Each release steps 2 and 3, with `<n>` 0. This proof is not
   optional.

6. **Sign-in and maintenance notices.** Add `https://<host>/` to tyre-pwa's SPA redirect URIs in
   the Entra admin center, and keep the ones that are there. Then read them back:

   ```bash
   az staticwebapp show -g $RG -n stapp-tyre-$ENV --query defaultHostname -o tsv   # the host
   az login --tenant 9f571f6c-5e2c-42ad-9cc2-e173ef4a0c19 --allow-no-subscriptions
   az ad app show --id 15552f43-eb78-438b-9c3d-809c5024e25e --query spa.redirectUris
   az login --tenant 9688ca2b-20f0-45ba-a560-11b5cfbde338
   az account set --subscription 5a61b832-e331-4529-95ed-ae7b07a9697d
   ```

   Expect `http://localhost:5173/`, staging's origin and production's, each ending in `/`.

   Azure emails a planned maintenance notice five days ahead, through a Service Health alert:

   ```bash
   az monitor activity-log alert list --query "[].{name:name, rg:resourceGroup, enabled:enabled, conditions:condition.allOf}" -o json
   ```

   If no enabled alert on the subscription has the category `ServiceHealth` and covers
   `Maintenance`, make one:

   ```bash
   sub=$(az account show --query id -o tsv)
   ag=$(az monitor action-group show -g $RG -n ag-tyre-owner --query id -o tsv)
   [ -n "$ag" ] && \
     az monitor activity-log alert create -g $RG -n alert-tyre-maintenance \
       --condition category=ServiceHealth and properties.incidentType=Maintenance \
       --scope "/subscriptions/$sub" --action-group "$ag" \
       --description "Azure planned maintenance, including psql-tyre-prod (NFR-AVL-003)" -o none
   ```

   Pass each notice for `psql-tyre-prod` to BAC at least 48 hours ahead (NFR-AVL-003). The
   server's own window is Sunday 02:00 to 03:00 SAST. A critical security update can come with
   less notice, or none.

7. **The first release:** Promote to production in `environment-release.md`. The step "Staging
   passed this image" may warn about the registry's default login server, which is harmless. If it
   fails to sign in to the registry, run step 2's first block again with `--role Reader`, then
   re-run the failed jobs.

8. **Verify:**

   - Signing in at `https://<host>/` with the staging test account shows "Your account is not set
     up", and `/api/me` answers 403. That proves that the two environments are apart.
   - The backup, storage and lock settings are live:

   ```bash
   az postgres flexible-server show -g $RG -n $PG --query "{retention: backup.backupRetentionDays, geo: backup.geoRedundantBackup, window: maintenanceWindow}" -o json
   az storage account blob-service-properties show --account-name sttyre$ENV -g $RG --query "{versioning: isVersioningEnabled, blobDays: deleteRetentionPolicy.days, containerDays: containerDeleteRetentionPolicy.days}" -o json
   az lock list -g $RG -o table
   az containerapp show -g $RG -n ca-api-$ENV --query properties.template.scale.minReplicas -o tsv
   ```

   Expect 30, `Enabled` and the window `Enabled`, 0, 0, 0; then `true`, 30 and 30; then two
   `CanNotDelete` locks; then `1`.

Production starts with no fleet in it. `provision-a-tenant.md` adds one.

## Reset staging's database

Staging's data can be thrown away. This was last done on 11 Oct 2026, before the API served from
it.

1. **Drop the database.** The command asks you to confirm. Production's is never dropped:

   ```bash
   [ "$ENV" = staging ] && az postgres flexible-server db delete -g $RG -s $PG -n tyre
   ```

   If Azure refuses because sessions are open, list them and stop to decide:

   ```bash
   pw=$(az keyvault secret show --vault-name $KV -n psql-admin-password --query value -o tsv)
   docker run --rm -e PGPASSWORD="$pw" postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea psql \
     "host=$PG.postgres.database.azure.com dbname=postgres user=tyreadmin sslmode=require" -At \
     -c "SELECT pid, usename, application_name FROM pg_stat_activity WHERE datname = 'tyre';"
   unset pw
   ```

2. **Make it again** by applying the platform template, which declares its collation. Never type
   a `CREATE DATABASE`.
3. **Migrate** with the hand `up` and `version`, from a checkout of the commit that staging runs.
   The logins and their passwords live on the server, so they outlast the drop.
4. **Run Each release**, then load Sandbox Fleet and the demonstration tenant
   (`provision-a-tenant.md`).
