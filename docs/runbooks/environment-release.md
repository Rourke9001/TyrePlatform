# Release an environment

The owner's runbook for both environments: staging (TYRE-368 and TYRE-79,
spec `docs/superpowers/specs/2026-10-09-staging-deploy-path-design.md`,
section 4) and production (TYRE-397, spec
`docs/superpowers/specs/2026-10-19-production-environment-design.md`).
`ENV` names the environment in every command: `staging` or `prod`. Every
`az` write here is the owner's. CI never runs these.

Run every block in Git Bash, from the repo root, in one shell: the `infra/`
and `db/migrations` paths are relative, and later blocks use the `ENV`,
`RG`, `PG`, `KV` and `KVAPI` the first one sets. That block also exports
`MSYS_NO_PATHCONV=1`, because Git Bash otherwise rewrites the `-v` mount,
`-path=/migrations` and `/subscriptions/...` arguments into Windows paths.
In a new shell, run **Before anything** again first.

Run a release from its own worktree, never from a checkout another session
shares: `git worktree add --detach ../TyrePlatform-release origin/develop`,
then `cd` there. Another session's `git switch` moves a shared checkout
between two of your blocks (TYRE-397). Every block that writes production
checks `[ "$ENV" = prod ]` first.

## Before anything

```bash
export MSYS_NO_PATHCONV=1
az login --tenant 9688ca2b-20f0-45ba-a560-11b5cfbde338
az account show --query "{subscription:id, tenant:tenantId}" -o table
ENV=staging   # or prod
RG=rg-tyre-$ENV; PG=psql-tyre-$ENV; KV=kv-tyre-$ENV; KVAPI=kv-tyre-api-$ENV
```

The subscription must be `5a61b832-e331-4529-95ed-ae7b07a9697d`. If
`az account show` shows another one, run
`az account set --subscription 5a61b832-e331-4529-95ed-ae7b07a9697d`. The
CLI's default tenant is the CIAM one, which has no subscription. Both
environments live in this subscription (ADR-0017).

`KV` is the owner's vault and holds the three passwords; `KVAPI` is the
API's and holds `database-url` and `job-database-url` and nothing else
(TYRE-435, TYRE-371).

Staging's server is left running (U232, ADR-0017's 2026-11-18 amendment).
A stopped one takes the API down, since the API pings the database at
startup and exits without it, and fails the nightly job, which raises its
alert. Azure can still stop a server, so the staging deploy starts it
first. Production's server is never stopped.

## One-time bring-up: staging

The record of staging's bring-up, run before the TYRE-79 merge on 11 Oct
2026. Step 4's apply block is the one both environments use for every
later platform apply.

Before the TYRE-79 merge, bring-up runs on the TYRE-79 branch, because
step 4 needs `infra/platform.bicep` and only that branch has it until the
merge. Migrations are applied only from `develop`, and the rule still
holds because TYRE-79 adds no migration, so bring-up applies only
migrations already on `develop`. Before step 5 runs the hand `up`, run
`git fetch`, then confirm that
`git diff --stat origin/develop -- db/migrations` prints nothing. If it
prints anything, stop.

1. **Read access to the vault.** Until step 4 lands the Secrets Officer
   grant, give yourself Secrets User (a different role, so the two do not
   collide). An empty `--scope` would widen the grant to the whole
   subscription, so the block checks both values first:

   ```bash
   me=$(az ad signed-in-user show --query id -o tsv)
   kvid=$(az keyvault show -n $KV --query id -o tsv)
   echo "me=$me kvid=$kvid"   # both must be non-empty
   [ -n "$me" ] && [ -n "$kvid" ] && \
     az role assignment create --assignee-object-id "$me" --assignee-principal-type User \
       --role "Key Vault Secrets User" --scope "$kvid"
   ```

2. **Prove the secrets.** This connects to Postgres, so first run **Each
   release** step 1 below: a stopped server or a stale firewall IP fails the
   connection whatever `database-url` holds. `$KV` must hold the three
   passwords and `$KVAPI` only `database-url` and `job-database-url`.
   `database-url` must connect as `app_login` and `job-database-url` as
   `app_job`, neither of which is a superuser, bypasses RLS or is a member
   of `tyreadmin` or `azure_pg_admin` (CLAUDE.md rule 1). Roles outlive the
   database drop in step 5, so a hand change from an earlier bring-up would
   survive it:

   ```bash
   [ "$KV" = "kv-tyre-$ENV" ] && [ "$KVAPI" = "kv-tyre-api-$ENV" ] && echo "vaults match $ENV" || echo "vaults do not match $ENV"
   az keyvault secret list --vault-name $KV --query "[].name" -o tsv
   az keyvault secret list --vault-name $KVAPI --query "[].name" -o tsv
   dsn=$(az keyvault secret show --vault-name $KVAPI -n database-url --query value -o tsv)
   docker run --rm -e DSN="$dsn" postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea sh -c \
     'psql "$DSN" -At -F " " -c "SELECT current_user, rolsuper, rolbypassrls, pg_has_role(current_user, '"'tyreadmin'"', '"'MEMBER'"'), pg_has_role(current_user, '"'azure_pg_admin'"', '"'MEMBER'"') FROM pg_roles WHERE rolname = current_user;"'
   case "$dsn" in *pool_max_conns*) echo "database-url names pool_max_conns" ;; *) echo "database-url names no pool_max_conns" ;; esac
   case "$dsn" in *"@$PG.postgres.database.azure.com"[:/]*) echo "database-url names $PG" ;; *) echo "database-url does not name $PG" ;; esac
   dsn=$(az keyvault secret show --vault-name $KVAPI -n job-database-url --query value -o tsv)
   docker run --rm -e DSN="$dsn" postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea sh -c \
     'psql "$DSN" -At -F " " -c "SELECT current_user, rolsuper, rolbypassrls, pg_has_role(current_user, '"'tyreadmin'"', '"'MEMBER'"'), pg_has_role(current_user, '"'azure_pg_admin'"', '"'MEMBER'"') FROM pg_roles WHERE rolname = current_user;"'
   case "$dsn" in *pool_max_conns*) echo "job-database-url names pool_max_conns" ;; *) echo "job-database-url names no pool_max_conns" ;; esac
   case "$dsn" in *"@$PG.postgres.database.azure.com"[:/]*) echo "job-database-url names $PG" ;; *) echo "job-database-url does not name $PG" ;; esac
   unset dsn
   ```

   The first line must be `vaults match <env>`. On `vaults do not match`,
   stop and run Before anything again: every read below follows the two
   variables, so a name left in the shell from the other environment
   proves that environment's vault instead. The first list must show `psql-admin-password`,
   `pg-app-login-password` and `pg-app-job-password`, and neither DSN. The
   second must show `database-url` and `job-database-url` and nothing else,
   because the API identity can read whatever its vault holds, and the
   daily job runs as it. Then expect `app_login f f f f`. Anything else stops the
   bring-up: a revision cannot activate without a working `database-url`.
   Judge a failed connection only after Each release step 1 has run. The
   third line of the `database-url` reads must be `database-url names
   psql-tyre-<env>`: an `app_login` on the other environment's server
   passes the role check too.

   The `job-database-url` reads expect the same three verdicts for
   `app_job`: `app_job f f f f`, `job-database-url names no pool_max_conns`
   and `job-database-url names psql-tyre-<env>`. On the release that carries
   TYRE-371, read them only after its migrate and The daily job's step 2:
   `app_job` exists from 000063, and its password is set after it.

   Then expect `database-url names no pool_max_conns`. The `case` prints a
   verdict, never the value. If it prints `database-url names
   pool_max_conns`, rewrite the secret without it before the next release:
   a DSN's own `pool_max_conns` overrides the pool of 7 (ADR-0005,
   TYRE-305). Post the result on TYRE-305.

3. **The deploy identity's credential and the GitHub environment.**

   The new token's subject is `...:environment:$ENV` whatever the owner and
   repo portion looks like, so the old `ref:` credential can never serve as
   a fallback: if the portion is wrong, the first deploy fails at
   `azure/login`. List the live credential first and copy its owner and
   repo portion byte for byte into the new subject. The form below is what
   the live credential showed on 9 Oct 2026; the listing is the authority.
   The block also writes the GitHub environment and its branch policy, which
   need Administration and Environments write, so it runs in the owner's own
   terminal, not in a Claude session (`docs/runbooks/github-access.md`).

   ```bash
   az identity federated-credential list -g $RG --identity-name id-tyre-deploy-$ENV --query "[].{name:name,subject:subject}" -o table
   az identity federated-credential create -g $RG --identity-name id-tyre-deploy-$ENV \
     -n github-env-$ENV --issuer https://token.actions.githubusercontent.com \
     --subject "repo:Rourke9001@92760271/TyrePlatform@1340948199:environment:$ENV" \
     --audiences api://AzureADTokenExchange
   gh api -X PUT repos/Rourke9001/TyrePlatform/environments/$ENV \
     -F "deployment_branch_policy[protected_branches]=false" \
     -F "deployment_branch_policy[custom_branch_policies]=true"
   gh api -X POST repos/Rourke9001/TyrePlatform/environments/$ENV/deployment-branch-policies \
     -f name=develop -f type=branch
   ```

   Production's credential and environment are Production bring-up step 2.
   Keep the old `github-main` credential until a deploy's "OIDC subject"
   step prints
   `sub: repo:Rourke9001@92760271/TyrePlatform@1340948199:environment:staging`
   exactly; then delete it:
   `az identity federated-credential delete -g $RG --identity-name id-tyre-deploy-$ENV -n github-main`.

4. **The platform template.** First start the server if it is stopped (an
   apply against a stopped server fails), and read the extension list now in
   force, so the template's value drops nothing added by hand. The password
   is read from the vault, the IP live and the owner's alert address from
   the live `ag-tyre-owner`, every time, and all three reach the template
   through `infra/platform.$ENV.bicepparam`, which reads them from the
   apply's environment. Run this whole block, never the apply line alone:
   alone it fails, because the param file finds none of the four variables.

   On the first apply on an environment that has no `ag-tyre-owner` yet,
   the address read finds nothing: type the owner's alert address after
   `email=` on the line that follows it, as Production bring-up step 6 has
   you type one. It is never written to a file, since the repo is public
   (ADR-0025).

   Before any apply that changes `infra/platform.bicep` or a platform param
   file, run the same block once with
   `az deployment group what-if -g $RG -p infra/platform.$ENV.bicepparam`
   in place of `az deployment group create ... -o none`, and read every
   Create, Delete and Modify it lists before you apply.

   ```bash
   [ "$(az postgres flexible-server show -g $RG -n $PG --query state -o tsv)" = Stopped ] \
     && az postgres flexible-server start -g $RG -n $PG -o none
   az postgres flexible-server parameter show -g $RG -s $PG -n azure.extensions --query value -o tsv
   pw=$(az keyvault secret show --vault-name $KV -n psql-admin-password --query value -o tsv)
   ip=$(curl -s https://api.ipify.org)
   me=$(az ad signed-in-user show --query id -o tsv)
   email=$(az monitor action-group show -g $RG -n ag-tyre-owner --query "emailReceivers[0].emailAddress" -o tsv 2>/dev/null)
   [ -n "$email" ] || email=   # only when no group exists yet: type the address after the =
   echo "ip=$ip me=$me pw-length=${#pw} email-length=${#email}"   # all four must be non-empty
   [ -n "$pw" ] && [ -n "$ip" ] && [ -n "$me" ] && [ -n "$email" ] && \
     PG_ADMIN_PASSWORD="$pw" DEPLOYER_OBJECT_ID="$me" DEV_MACHINE_IP="$ip" OWNER_ALERT_EMAIL="$email" \
     az deployment group create -g $RG -n platform-$(date +%Y%m%d%H%M) \
       -p infra/platform.$ENV.bicepparam -o none
   unset pw email
   az postgres flexible-server parameter show -g $RG -s $PG -n azure.extensions --query value -o tsv
   ```

   If the first `parameter show` lists an extension other than `PGCRYPTO` and
   `BTREE_GIST`, stop: add it to `platform.bicep` first. Expect the second to
   print `PGCRYPTO,BTREE_GIST` (order may differ).

   The first what-if after TYRE-371 lists two Creates, `ag-tyre-owner` and
   `alert-tyre-daily-job-<env>`. On production the group may read as a
   Modify instead: Production bring-up step 6 made it by hand, and the
   template takes it over under the same name.

   After every platform apply, list the API identity's roles:

   ```bash
   apid=$(az identity show -g $RG -n id-tyre-api-$ENV --query principalId -o tsv)
   echo "apid=$apid"   # must be non-empty
   [ -n "$apid" ] && az role assignment list --assignee-object-id "$apid" --all --include-groups \
     --query "[].{role:roleDefinitionName, scope:scope}" -o table
   ```

   Expect exactly three rows: `AcrPull` on `crtyrestaging`,
   `Key Vault Secrets User` on `kv-tyre-api-<env>`, and
   `Storage Blob Data Contributor` on the `photos` container of
   `sttyre<env>` (TYRE-152). Any other row stops the
   release: a role on `kv-tyre-<env>` lets the API read the admin password,
   which bypasses RLS (TYRE-435, CLAUDE.md rule 1). `--include-groups`
   also lists a role the identity holds through a group, which a direct
   listing misses.

   **The deploy's check.** Every deploy, staging and production, a release
   or a rollback dispatch, runs `scripts/deploy-roles.sh` in its "API
   identity's roles" step before it changes anything. It is the standing
   check of this listing on every release (TYRE-438). The listing above
   still runs after every platform apply, because the check runs only when
   a deploy runs and sees only what the deploy identity can read. When a
   deploy fails on it, read the rows the step printed and its `::error::`
   line, which names a rule:
   - Rule 1 or 2: remove the grant it names, never one of the expected
     rows the listing above names, then re-run the failed jobs.
   - Rule 3: `kv-tyre-<env>` is not in RBAC mode. The platform apply
     restores it; then re-run the failed jobs.
   - Rule 4 or 5: there is no grant to remove. The check could not read what
     it needs to prove the vault clean, and a check that cannot see is not
     weakened to pass. Post the log on TYRE-438 (spec
     `docs/superpowers/specs/2026-11-19-deploy-role-check-and-identity-hardening-design.md`,
     section 7).

   After every platform apply, list the deploy identity's own roles too:

   ```bash
   dpid=$(az identity show -g $RG -n id-tyre-deploy-$ENV --query principalId -o tsv)
   echo "dpid=$dpid"   # must be non-empty
   [ -n "$dpid" ] && az role assignment list --assignee-object-id "$dpid" --all --include-groups \
     --query "[].{role:roleDefinitionName, scope:scope}" -o table
   ```

   Expect `TyrePlatform deploy <env>` on `rg-tyre-<env>`, and `AcrPush`
   (staging) or `AcrPull` (production) on `crtyrestaging`. Contributor on
   the group shows as well only until Narrowing the deploy identity, below,
   has run its step 3 on that environment. Any other row stops, and so does
   a missing one: staging pushes the image and its record under `AcrPush`
   alone once Contributor is gone.

   After TYRE-402, the what-if must show no Create or Delete of the API
   identity's AcrPull assignment on `crtyrestaging`: the grant moved into
   the `acr-pull.bicep` module with the same name, so either means the name
   drifted. Stop and fix the template before applying. A Modify of its
   `principalId` to a `reference(...)` is noise, listed below.

   **Staging's what-if noise**, read on 12 Dec 2026, at TYRE-507's
   platform apply: eleven Modifies and nothing else.
   They are `cae-tyre-staging` (`peerAuthentication`,
   `peerTrafficConfiguration`, `customerId`), six role assignments
   (`principalId`, `principalType`), `psql-tyre-staging` (read-only
   properties), `blobServices/default` (`allowPermanentDelete`), the
   `photos` container (encryption scope) and `stapp-tyre-staging` (its
   repository properties). The six role assignments are the API
   identity's three, AcrPull on `crtyrestaging`, Secrets User on
   `kv-tyre-api-staging` and Storage Blob Data Contributor on `photos`,
   the deploy identity's `TyrePlatform deploy staging` on the group
   (TYRE-438), and the migrate identity's two, AcrPull on `crtyrestaging`
   and Key Vault Secrets User on `kv-tyre-staging` (TYRE-434), each a
   `principalId` to `reference(...)` Modify like the others. Anything beyond
   them is a real change: read it before applying. Staging's first apply
   after TYRE-397, which added the blob protections, ran on 20 Oct 2026 as
   step 0 of the switch-over below.

   **Production's what-if noise**, read on 14 Dec 2026, after the catch-up
   promotion's apply (TYRE-438 comment 14714): nine Modifies, no Create or
   Delete. They are `cae-tyre-prod` (`customerId`, `peerAuthentication`,
   `peerTrafficConfiguration`), four role assignments (`principalId` to a
   `reference(...)`, `principalType` no effect: `TyrePlatform deploy prod`,
   and the API identity's Secrets User, photos Blob Data Contributor and
   AcrPull), `psql-tyre-prod` (read-only properties: `dataEncryption`,
   `network`, `replica`, `replicationRole`, `storage.iops/tier/type`),
   `blobServices/default` (`allowPermanentDelete`), the `photos` container
   (encryption scope) and `stapp-tyre-prod` (its repository properties).
   Anything beyond them is a real change: read it before applying.

   Then remove step 1's grant, now that Secrets Officer is live. Re-derive
   every value in this block, because step 1 may have run in another session,
   and an empty `--scope` widens the delete to every match. List first, and
   delete only if the list shows exactly the one assignment:

   ```bash
   me=$(az ad signed-in-user show --query id -o tsv)
   kvid=$(az keyvault show -n $KV --query id -o tsv)
   echo "me=$me kvid=$kvid"   # both must be non-empty
   az role assignment list --assignee-object-id "$me" --role "Key Vault Secrets User" --scope "$kvid" -o table
   # Only after the list shows exactly one row:
   [ -n "$me" ] && [ -n "$kvid" ] && \
     az role assignment delete --assignee-object-id "$me" --role "Key Vault Secrets User" --scope "$kvid"
   ```

5. **Reset, then migrate (staging only).** Staging's data is disposable
   (U116), and its schema predates 000001's later edits (TYRE-368 comment
   13572).
   **First, drop** the database through ARM, which needs no assumption
   about who owns it inside Postgres. The command asks for confirmation;
   answer it yourself. The guard keeps it from running against production,
   whose database is never dropped:

   ```bash
   [ "$ENV" = staging ] && az postgres flexible-server db delete -g $RG -s $PG -n tyre
   ```

   If ARM refuses because sessions are open, list them as `tyreadmin` from
   the `postgres` database and stop to decide:

   ```bash
   pw=$(az keyvault secret show --vault-name $KV -n psql-admin-password --query value -o tsv)
   docker run --rm -e PGPASSWORD="$pw" postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea psql \
     "host=$PG.postgres.database.azure.com dbname=postgres user=tyreadmin sslmode=require" -At \
     -c "SELECT pid, usename, application_name FROM pg_stat_activity WHERE datname = 'tyre';"
   unset pw
   ```

   The 21 Aug image never connects, so none are expected.

   **Then recreate** it by re-running the step 4 apply block (the first one),
   which recreates `tyre` with the collation the template declares. Never use
   a hand-typed `CREATE DATABASE`. Right after the grant swap, the Secrets
   Officer grant can take a few minutes to take effect, so if `pw-length=0`
   prints, wait and re-run.

   Then When a migrate fails' hand `up` and `version`, below, from this
   checkout, and **Each release** step 4. Leave Each release step 5 for
   step 6 below: the image serving now is the one the merge replaces, and
   it never serves this schema. Tenants come from `provision-a-tenant.md`: on staging,
   Sandbox Fleet through that runbook and the demonstration tenant, and
   nothing else (U116).

6. **Merge TYRE-79.** The merge is the new pipeline's first run. Do not apply
   `infra/app.bicep` by hand first: the 21 Aug image has no `/readyz` and
   would never pass readiness.

   Once the merge's deploy is green, run **Each release** step 5 to record
   the release table's first row: the image read live then, with the version
   and dirty flag that the hand `version` printed during step 5 above.

### Switching staging to the API's own vault (TYRE-435)

Done on 20 Oct 2026 (TYRE-435 comments 13861 and 13865). The steps stay
as the record of how a vault split reaches a running environment, and they
are not run again.

Staging's API moves to `kv-tyre-api-staging` around the TYRE-435 merge
(spec `docs/superpowers/specs/2026-10-19-api-own-vault-design.md`,
section 4.2). Every merge to `develop` applies `infra/app.bicep`, and from
that merge on it names the new vault. So the vault, its grant and its
secret exist, and the API identity has read the secret from the new vault,
before the merge. The old grant goes only after the merge's deploy is
green: until then it keeps any other deploy to staging working. The branch,
`TYRE-435-scope-api-vault-grant`, adds no migration. Its PR stays a draft
until steps 0 to 2 are done.

0. **Staging's first apply after TYRE-397**, from `develop` as it stood
   before the TYRE-435 merge, if it has not run. Its what-if was read
   against a baseline from the parent of TYRE-397's spec commit, in that
   template's own form (`-f infra/platform.bicep -p env=$ENV ...`), and the
   two runs differed only in the Modify of `blobServices/default`. It has
   run when
   `az storage account blob-service-properties show --account-name sttyre$ENV -g $RG --query isVersioningEnabled -o tsv`
   prints `true`. If it runs, its role listing shows two rows here:
   `AcrPull` on `crtyrestaging` and `Key Vault Secrets User` on
   `kv-tyre-staging`. Any other row stops.

1. **Apply from the branch**, once stage 5 shows no open Critical or
   Important finding and before the merge. First:

   ```bash
   git fetch origin
   git switch TYRE-435-scope-api-vault-grant
   git merge-base --is-ancestor origin/develop HEAD && echo "the branch contains develop"
   [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/TYRE-435-scope-api-vault-grant)" ] && [ -z "$(git status --porcelain)" ] && echo "the branch matches origin and is clean"
   ```

   It must print both lines. If the first is missing, rebase onto
   `origin/develop`, push with `git push --force-with-lease`, and re-run
   this block. If the rebase brought in a change to `infra/`, stage 5 runs
   again first. If only the second line is missing, `git status` says why:
   stash a local edit, or run `git pull --ff-only` if origin is ahead. An
   edit you mean to keep goes on the PR and through stage 5 first, because
   the apply must be of the reviewed branch. Do not apply until both lines
   print: an apply from a stale or edited checkout puts a `platform.bicep`
   on staging that the PR does not hold.

   If the PR merged before this step, the first line can never print. Cancel
   the merge's `develop` run while it is still queued (`gh run cancel <id>`),
   so its deploy never applies `infra/app.bicep`. Apply from the merge
   commit once `git diff --quiet <reviewed head> HEAD -- infra` succeeds,
   run step 2, and then `gh run rerun <id>` as step 3's deploy
   (`docs/lessons.md`, 2026-10-20).

   Then run the branch's **Before anything** again, so `KVAPI` is set:
   step 0 ran under `develop`'s, which sets none. Then run bring-up step 4's
   block in what-if form twice, from `git switch --detach origin/develop`
   and then from the branch again
   (`git switch TYRE-435-scope-api-vault-grant`). The branch's run adds
   three Creates, `kv-tyre-api-staging` and two role assignments on it, and
   no Delete or Modify beyond the first run's. The API identity's
   assignment on `kv-tyre-staging` is absent from the branch's run, or
   shows as Ignore: the template does not declare it. Anything else stops.
   Then run bring-up step 4's apply block from the branch, and its role
   listing, which shows three rows here: the two expected ones and Secrets
   User on `kv-tyre-staging`. If a later review fix changes
   `infra/platform.bicep`, run this step again before the merge.

2. **Copy `database-url`, then read it as the API identity.**

   ```bash
   dsn=$(az keyvault secret show --vault-name $KV -n database-url --query value -o tsv)
   echo "KV=$KV KVAPI=$KVAPI dsn-length=${#dsn}"   # kv-tyre-staging, kv-tyre-api-staging, then a non-zero length
   [ "$KV" = "kv-tyre-$ENV" ] && [ "$KVAPI" = "kv-tyre-api-$ENV" ] && [ -n "$dsn" ] && \
     az keyvault secret set --vault-name $KVAPI -n database-url --value="$dsn" -o none && \
     copy=$(az keyvault secret show --vault-name $KVAPI -n database-url --query value -o tsv) && \
     { [ "$copy" = "$dsn" ] && echo "database-url copies match" || echo "database-url copies differ"; }
   unset dsn copy
   ```

   Expect `database-url copies match`. On `database-url copies differ`,
   stop and do not merge: re-run the block, and if the copies still
   differ, post on TYRE-435. A Forbidden on the write means the new Secrets
   Officer grant is not in force yet: wait a few minutes and re-run. Then
   run bring-up step 2's secrets proof, where `kv-tyre-staging` still lists
   `database-url` too until step 4.

   Then create the proof job and run it once (the blocks after this list),
   at least ten minutes after step 1's apply. Expect the execution to be
   `Failed` with `psql-admin-password: READ` and
   `database-url: HTTP 200, length <n>`. The `READ` is the defect, seen as
   the API identity, and shows the job can see a read. The `200` shows the
   API identity reads the new vault before the merge relies on it: a
   container app's secrets belong to the app, not to a revision, so a
   reference that fails is not something to find out at the merge. If the
   `database-url` line shows `HTTP 403`, the new grant is not in force yet:
   wait ten minutes and run the job again. Any other HTTP code stops: keep
   the PR a draft and post the log on TYRE-435. A run that shows
   `psql-admin-password: refused`, or no log lines at all, means the
   control failed: check `KV=` in the creation block's echo line and the
   role listing, post on TYRE-435, and stop.

   Keep this run's execution name, status and log lines: post them on
   TYRE-435 now, or paste them into the draft of step 4's comment. The
   lines stay in the workspace, but step 4 usually runs days later, beyond
   the log query's `ago(2h)`: widen it if you need them again. Keep the job
   until step 4. Then mark the PR ready for review.

3. **Merge.** A green deploy means a revision started with `DATABASE_URL`
   resolved from `kv-tyre-api-staging`. Confirm the reference it runs:

   ```bash
   az containerapp show -g $RG -n ca-api-$ENV --query "properties.configuration.secrets[?name=='database-url'].keyVaultUrl" -o tsv
   ```

   Expect `https://kv-tyre-api-staging.vault.azure.net/secrets/database-url`.
   If the deploy is red, or the URL is any other, stop: keep the old grant
   and secret in place, and post on TYRE-435. The old grant is what keeps
   other deploys to staging working.

   Until step 4, Each release on staging finds `database-url` in both
   vaults, and the role listing after a platform apply shows three rows.
   Both are expected in this window only.

4. **After the deploy is green: the removals, then the proof again.** In
   this order:
   - Delete the old grant. The block checks that `$KV` is the owner's
     vault, because a list scoped to either vault shows exactly one row,
     and counts the rows rather than leaving the count to the eye:

     ```bash
     revoked=
     apid=$(az identity show -g $RG -n id-tyre-api-$ENV --query principalId -o tsv)
     kvid=$(az keyvault show -n $KV --query id -o tsv)
     echo "apid=$apid kvid=$kvid"   # both non-empty, and kvid ends in /vaults/kv-tyre-<env>
     case "$kvid" in */vaults/kv-tyre-$ENV) ;; *) echo "not the owner's vault"; kvid="" ;; esac
     [ -n "$apid" ] && [ -n "$kvid" ] && \
       az role assignment list --assignee-object-id "$apid" --role "Key Vault Secrets User" --scope "$kvid" -o table
     n=$([ -n "$apid" ] && [ -n "$kvid" ] && az role assignment list --assignee-object-id "$apid" \
       --role "Key Vault Secrets User" --scope "$kvid" --query "length(@)" -o tsv)
     echo "rows=$n"   # must be 1
     [ "$n" = 1 ] && az role assignment delete --assignee-object-id "$apid" --role "Key Vault Secrets User" --scope "$kvid" && \
       revoked=1 && echo "old grant deleted"
     ```

     The one row's scope ends in `/vaults/kv-tyre-staging`. On any other
     `rows=`, stop and delete nothing: post the listing on TYRE-435.
   - Delete the old secret, in the same shell and after the block above,
     which sets `revoked` only once it has deleted the one grant on the
     owner's vault:
     `[ "${revoked:-}" = 1 ] && az keyvault secret delete --vault-name $KV -n database-url -o none && echo "old secret deleted"`.
     If the block did not print `old grant deleted`, this deletes nothing
     and prints nothing.
     Soft delete keeps it for 7 days, recoverable only by a Secrets
     Officer, which the API identity is not. No purge.
   - Wait ten minutes ("allow several minutes for role assignments to
     refresh", Key Vault RBAC guide), then run the job again. Ten minutes
     is enough, not the 24 hours the Container Apps managed identity page
     mentions: that cache holds tokens, and Key Vault checks the role
     assignment on each request, so a cached token carries no role. Expect
     `Succeeded` with `psql-admin-password: refused` and
     `database-url: HTTP 200, length <n>`, `<n>` as in step 2. A `READ`
     after a further ten minutes is a finding: stop and post it on
     TYRE-435.
   - Read this run's log lines (the log block after this list) and keep
     them with its execution name and status. Then delete the job:
     `az containerapp job delete -g $RG -n job-tyre-kv-proof --yes -o none`.
   - Run bring-up step 2's secrets proof and bring-up step 4's role
     listing, both with their usual expectations: `database-url` only in
     `kv-tyre-api-staging`, and two rows.
   - Post on TYRE-435: both executions' statuses and log lines, the
     listing, the secrets proof's names, and the merge's deploy run. The
     first execution's lines are the ones step 2 kept.

**The proof job.** The API image is distroless with no shell, so the proof
cannot run inside the API (TYRE-435 spec, section 4.4). It runs as a
one-off Container Apps job with the API identity attached. Every value is
checked, and the guard keeps it on staging. The script goes to a temporary
file through a quoted heredoc, so nothing in it expands in your shell:

```bash
sub=$(az account show --query id -o tsv)
apiid=$(az identity show -g $RG -n id-tyre-api-$ENV --query id -o tsv)
apicid=$(az identity show -g $RG -n id-tyre-api-$ENV --query clientId -o tsv)
caeid=$(az containerapp env show -g $RG -n cae-tyre-$ENV --query id -o tsv)
echo "MSYS_NO_PATHCONV=$MSYS_NO_PATHCONV KV=$KV KVAPI=$KVAPI sub=$sub apiid=$apiid apicid=$apicid caeid=$caeid"   # 1, kv-tyre-staging, kv-tyre-api-staging, then four non-empty values
s=$(cygpath -m "$(mktemp)"); f=$(cygpath -m "$(mktemp)")
cat > "$s" <<'EOF'
set -u
tok=$(curl -s -H "X-IDENTITY-HEADER: $IDENTITY_HEADER" \
  "$IDENTITY_ENDPOINT?resource=https://vault.azure.net&api-version=2019-08-01&client_id=$API_CLIENT_ID" |
  jq -r '.access_token // empty')
[ -n "$tok" ] || { echo "no token for the API identity"; exit 2; }
admin=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $tok" \
  "https://$KV_OWNER.vault.azure.net/secrets/psql-admin-password?api-version=7.4")
api=$(curl -s -o /tmp/api.json -w '%{http_code}' -H "Authorization: Bearer $tok" \
  "https://$KV_API.vault.azure.net/secrets/database-url?api-version=7.4")
len=$(jq -r '.value // "" | length' /tmp/api.json 2>/dev/null)
rm -f /tmp/api.json
case $admin in
  403) echo "psql-admin-password: refused" ;;
  200) echo "psql-admin-password: READ" ;;
  *) echo "psql-admin-password: HTTP $admin" ;;
esac
echo "database-url: HTTP $api, length ${len:-0}"
[ "$admin" = 403 ] && [ "$api" = 200 ] && [ "${len:-0}" -gt 0 ]
EOF
[ "$ENV" = staging ] && [ "$MSYS_NO_PATHCONV" = 1 ] && [ "$KV" = "kv-tyre-$ENV" ] && [ "$KVAPI" = "kv-tyre-api-$ENV" ] && \
  [ -n "$sub" ] && [ -n "$apiid" ] && [ -n "$apicid" ] && [ -n "$caeid" ] && \
python -c 'import json, sys; \
s, f, apiid, apicid, caeid, kv, kvapi = sys.argv[1:]; \
env = [{"name": "API_CLIENT_ID", "value": apicid}, {"name": "KV_OWNER", "value": kv}, {"name": "KV_API", "value": kvapi}]; \
job = {"location": "southafricanorth", \
  "identity": {"type": "UserAssigned", "userAssignedIdentities": {apiid: {}}}, \
  "properties": {"environmentId": caeid, \
    "configuration": {"triggerType": "Manual", "replicaTimeout": 300, "replicaRetryLimit": 0, \
      "manualTriggerConfig": {"parallelism": 1, "replicaCompletionCount": 1}}, \
    "template": {"containers": [{"name": "job-tyre-kv-proof", \
      "image": "mcr.microsoft.com/azure-cli:2.91.0@sha256:933eb8dcb81aecb6f77e03c5b8660f0a1dfa9e1d16525763a27f86ff3b83a044", \
      "command": ["/bin/bash", "-c", open(s).read().replace("\r", "")], \
      "env": env, "resources": {"cpu": 0.25, "memory": "0.5Gi"}}]}}}; \
json.dump(job, open(f, "w")); print("job body written")' \
  "$s" "$f" "$apiid" "$apicid" "$caeid" "$KV" "$KVAPI" && \
az rest --method put \
  --url "/subscriptions/$sub/resourceGroups/$RG/providers/Microsoft.App/jobs/job-tyre-kv-proof?api-version=2024-03-01" \
  --body @"$f" -o none
rm -f "$s" "$f"
az containerapp job show -g $RG -n job-tyre-kv-proof --query properties.provisioningState -o tsv
```

Expect `job body written`, then re-run the last line until it prints
`Succeeded`. On `Failed`, post the error on TYRE-435 and stop. Any other
state means Azure is still provisioning the job: wait and read it again.

The job and its container are both named `job-tyre-kv-proof`, which the
log query below relies on. The image is pinned by digest, as the runbook's other
images are. The admin password's response body goes to `/dev/null`, so
its value is never stored or printed, and the API's secret is reduced to a
length.

Each run of the job:

```bash
ex=$(az containerapp job start -g $RG -n job-tyre-kv-proof --query name -o tsv)
echo "execution=$ex"   # must be non-empty
[ -n "$ex" ] && az containerapp job execution show -g $RG -n job-tyre-kv-proof \
  --job-execution-name "$ex" --query properties.status -o tsv
```

Re-run the last command until it prints `Succeeded` or `Failed`. On
step 4's run the status is the verdict: `Succeeded` only on `refused` with
a non-empty `database-url`, so the log is evidence rather than the test.
On step 2's run `Failed` is expected, so the log lines are the test. If
`ex` comes back empty, list the executions instead:
`az containerapp job execution list -g $RG -n job-tyre-kv-proof --query "[].{name:name, status:properties.status, start:properties.startTime}" -o table`.

Then read the log from the workspace, a few minutes after the run ends.
Your CLI has no `az containerapp job logs` (checked 19 Oct 2026 on
2.88.0):

```bash
wid=$(az monitor log-analytics workspace show -g $RG -n log-tyre-$ENV --query customerId -o tsv)
[ -n "$wid" ] && az monitor log-analytics query -w "$wid" -o tsv --analytics-query \
  "ContainerAppConsoleLogs_CL | where (ContainerName_s == 'job-tyre-kv-proof' or ContainerGroupName_s startswith 'job-tyre-kv-proof') and TimeGenerated > ago(2h) | order by TimeGenerated asc | project TimeGenerated, ContainerGroupName_s, Log_s"
```

The query matches either the container's name or the replica's
`ContainerGroupName_s`, which starts with the execution's name and so with
the job's. Microsoft's jobs quickstart filters on the second ("Create a job
in Azure Container Apps", Query job run logs). The execution's name tells
the two runs' lines apart. `no token for the API identity`, or
an `IDENTITY_HEADER` unbound error, means the job got no identity endpoint:
stop and post the log on TYRE-435.

### Narrowing the deploy identity (TYRE-438)

Run once per environment. It replaces Contributor on `rg-tyre-<env>`, which
could set a new `tyreadmin` password and list the storage keys, with the
custom role `TyrePlatform deploy <env>` that `infra/platform.bicep`
declares, and turns shared-key access off on `sttyre<env>` (spec
`docs/superpowers/specs/2026-11-19-deploy-role-check-and-identity-hardening-design.md`,
sections 4.3, 4.4 and 6; U241).

- **Staging:** after the TYRE-438 merge's own staging deploy is green, from
  a clean `develop` worktree that includes the merge, with `ENV=staging` set
  in Before anything.
- **Production:** at the first promotion after the merge, from the `$sha`
  checkout, before the push (Promote to production, step 3).

1. **What-if.** Bring-up step 4's block in what-if form. Beyond what an
   unchanged re-apply shows (staging's noise list in bring-up step 4),
   expect a Create of the role definition `TyrePlatform deploy <env>`, a
   Create of its assignment to `id-tyre-deploy-<env>` on `rg-tyre-<env>`,
   and a Modify of `sttyre<env>` setting `allowSharedKeyAccess` to `false`.
   Production's `CanNotDelete` lock allows the property change.

   Another platform change on the same checkout shows here too, read as its
   own record says: on production's first promotion after TYRE-438 that may
   be The daily job's `ag-tyre-owner` and `alert-tyre-daily-job-prod`. One
   apply serves both records. If that record's apply has already run from
   this checkout, the three lines above are live and this what-if shows
   none of them: skip to step 2's listings and storage read. From a commit
   that carries TYRE-507, that change includes a Create of
   `alert-tyre-api-errors-<env>` when no earlier apply made it, read as
   The API error alert says. Anything else stops, and so does a refusal of
   the role definition: post it on TYRE-438.

2. **Apply.** Bring-up step 4's apply block. If it fails with
   `RoleDefinitionDoesNotExist`, the new definition has not reached every
   region yet: wait five minutes and run the apply block again, which is
   safe to repeat. Then bring-up step 4's API identity listing (three rows),
   and its deploy identity listing, which shows three here: the custom
   role, Contributor, and the registry role, `AcrPush` on staging or
   `AcrPull` on production.

   **If the registry row is missing, stop here and keep Contributor.** On
   staging, Contributor may be what lets the deploy push today, and step 6's
   proof does not push. Grant the registry role first, then run the
   listing again:

   ```bash
   dpid=$(az identity show -g $RG -n id-tyre-deploy-$ENV --query principalId -o tsv)
   acrid=$(az acr show -n crtyrestaging --query id -o tsv)
   role=AcrPull; [ "$ENV" = staging ] && role=AcrPush
   echo "dpid=$dpid acrid=$acrid role=$role"   # both ids non-empty; AcrPush on staging, AcrPull on prod
   [ -n "$dpid" ] && [ -n "$acrid" ] && \
     az role assignment create --assignee-object-id "$dpid" --assignee-principal-type ServicePrincipal \
       --role "$role" --scope "$acrid" -o none
   ```

   Then read the storage account:

   ```bash
   az storage account show -n sttyre$ENV -g $RG --query allowSharedKeyAccess -o tsv
   ```

   Expect `false`. Then run the what-if once more. A Modify of the new role
   definition or its assignment that changes no value, as the API
   identity's assignments show (`principalId`, `principalType`), is noise:
   post the lines on TYRE-438, and close-out adds them to the noise list in
   bring-up step 4.

3. **Remove Contributor.** Every value is re-derived and checked, and the
   rows are counted before the delete:

   ```bash
   dpid=$(az identity show -g $RG -n id-tyre-deploy-$ENV --query principalId -o tsv)
   rgid=$(az group show -n $RG --query id -o tsv)
   echo "dpid=$dpid rgid=$rgid"   # both non-empty, rgid ends in /resourceGroups/rg-tyre-<env>
   case "$rgid" in */resourceGroups/rg-tyre-$ENV) ;; *) echo "not this environment's group"; rgid="" ;; esac
   n=$([ -n "$dpid" ] && [ -n "$rgid" ] && az role assignment list --assignee-object-id "$dpid" \
     --role Contributor --scope "$rgid" --query "length(@)" -o tsv)
   echo "rows=$n"   # must be 1
   [ "$n" = 1 ] && az role assignment delete --assignee-object-id "$dpid" --role Contributor --scope "$rgid" && \
     echo "Contributor removed"
   ```

   On any other `rows=`, delete nothing and post the listing on TYRE-438.

4. **Wait ten minutes** for the change to take effect: Azure RBAC can take
   up to ten minutes to apply a removed assignment
   (<https://learn.microsoft.com/en-us/azure/role-based-access-control/troubleshooting>).

5. **The deploy identity's listing** (bring-up step 4) again: the custom
   role and the registry role, and no Contributor. A missing registry row
   stops: run step 7's grant-back.

6. **The proof.** A deploy that goes green under the narrow role, its "API
   identity's roles" step included.
   - Staging: read the commit staging runs, the SHA after `tyre-api:` in

     ```bash
     az containerapp show -g $RG -n ca-api-$ENV --query "properties.template.containers[0].image" -o tsv
     ```

     and dispatch **Deploy** from `develop` with `target` staging and that
     full SHA as `image_sha` (Roll back).
   - Production: Promote to production steps 3 and 4. Its `deploy-prod`
     jobs are the proof.

   **What staging's dispatch does not prove.** A rollback skips "Build and
   push images" and "Record that staging passed these images", the deploy's
   only pushes, and staging's server stays running (U232), so the
   server start is not exercised either. The next merge to `develop` is the
   push's proof: watch its deploy, and if a push fails with an
   authorization error, run step 7. The start is proved only the first time
   Azure has stopped the server before a deploy, and the same remedy holds
   then.

7. **If a deploy fails on a missing permission** (an `AuthorizationFailed`
   naming an action, or a refused push), grant Contributor back, re-run the
   failed jobs, and post the action on TYRE-438 as a finding. Once its fix
   is applied, run this record again from step 3. Every value is
   re-derived, since this can run days after step 3 in another shell:

   ```bash
   dpid=$(az identity show -g $RG -n id-tyre-deploy-$ENV --query principalId -o tsv)
   rgid=$(az group show -n $RG --query id -o tsv)
   echo "dpid=$dpid rgid=$rgid"   # both non-empty, rgid ends in /resourceGroups/rg-tyre-<env>
   case "$rgid" in */resourceGroups/rg-tyre-$ENV) ;; *) echo "not this environment's group"; rgid="" ;; esac
   [ -n "$dpid" ] && [ -n "$rgid" ] && az role assignment create --assignee-object-id "$dpid" \
     --assignee-principal-type ServicePrincipal --role Contributor --scope "$rgid" -o none
   ```

8. **Post on TYRE-438**: the what-if's extra lines, both listings, the
   storage read and the proof run's link.

## Production bring-up

The owner runs this after TYRE-435 merges (U141), from a checkout at or
after that merge, with `ENV=prod` set in Before anything. Production starts
empty: no tenant is created here, and BAC's account is made at TYRE-321's
live onboarding (U139). A new production has no vault and no secrets
before its first platform apply, so the order differs from staging's.

1. **The containers.** The resource group, the workspace with staging's
   retention, and the budget with staging's alerts. The budget CLI cannot
   set alerts, so staging's budget is read whole and written back under the
   new name, scope and amount; the alerts are never retyped:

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

   The read-back shows `amount` 50 and the same alerts as staging's. The
   budget starts on the first of this month, because a copy of staging's
   older start date could be refused.

2. **The deploy identity and the GitHub environment.** Production's identity
   gets AcrPull on staging's registry here, and its role on its own group
   from step 3's first platform apply, which declares it (TYRE-438). It
   reads nothing beyond its group but the registry (ADR-0017). An empty
   `--scope` would widen a grant, so every value is checked first:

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

   The credential's subject names the GitHub environment `production`, not
   `$ENV`. List staging's live credential and copy its owner and repo
   portion byte for byte, as staging's step 3 says; the form below is what
   it showed on 9 Oct 2026. The block also writes the GitHub environment, its
   branch policy and a variable, which need Administration and Environments
   write, so it runs in the owner's own terminal, not in a Claude session
   (`docs/runbooks/github-access.md`):

   ```bash
   az identity federated-credential list -g rg-tyre-staging --identity-name id-tyre-deploy-staging --query "[].{name:name,subject:subject}" -o table
   az identity federated-credential create -g $RG --identity-name id-tyre-deploy-$ENV \
     -n github-env-production --issuer https://token.actions.githubusercontent.com \
     --subject "repo:Rourke9001@92760271/TyrePlatform@1340948199:environment:production" \
     --audiences api://AzureADTokenExchange
   gh api -X PUT repos/Rourke9001/TyrePlatform/environments/production \
     -F "deployment_branch_policy[protected_branches]=false" \
     -F "deployment_branch_policy[custom_branch_policies]=true"
   gh api -X POST repos/Rourke9001/TyrePlatform/environments/production/deployment-branch-policies \
     -f name=main -f type=branch
   [ -n "$cid" ] && gh variable set AZURE_CLIENT_ID --env production --body "$cid" -R Rourke9001/TyrePlatform
   gh variable list --env production -R Rourke9001/TyrePlatform
   ```

   The read-back must show `AZURE_CLIENT_ID` with production's client id.
   An environment variable overrides the repository's, which is staging's:
   without it the deploy would log in with staging's client id, whose
   credentials never match `environment:production`, so the login fails.

   If the staging listing above still shows `github-main`, delete it as
   staging's step 3 says: a job on `main` with no environment could
   otherwise log in as staging's deployer.

   Production's identity has AcrPull alone, not Reader, on `crtyrestaging`
   (ADR-0017's 2026-10-19 amendment). Two things the first deploy can show:
   - The "Staging passed this image" step may print a warning that names
     `crtyrestaging.azurecr.io` as the default registry login server. That
     is the CLI's fallback for a registry the identity cannot list, and it
     is expected.
   - If that step fails at `az acr login` with an authorization error,
     grant Reader on `crtyrestaging` to `id-tyre-deploy-prod` (the AcrPull
     block above with `--role Reader`) and re-run the failed jobs. The
     guard admits the re-run while its commit is still `main`'s head.

3. **The first platform apply.** The vault does not exist yet, so the admin
   password is generated here and kept in this shell for step 4. It is
   never echoed. Azure wants three character classes, so the block checks
   for an upper-case letter, a lower-case letter and a digit. Staging's
   step 1 grant is not needed: this apply grants you Secrets Officer on both
   new vaults, `kv-tyre-prod` and `kv-tyre-api-prod`.

   ```bash
   for _ in 1 2 3 4 5; do
     pw=$(python -c 'import secrets; print(secrets.token_urlsafe(32))')
     [[ $pw =~ [[:upper:]] && $pw =~ [[:lower:]] && $pw =~ [[:digit:]] ]] && break
     pw=""
   done
   ip=$(curl -s https://api.ipify.org)
   me=$(az ad signed-in-user show --query id -o tsv)
   email=   # the owner's alert address, typed after the =, as staging's step 4 says
   echo "ENV=$ENV RG=$RG ip=$ip me=$me pw-length=${#pw} email-length=${#email}"   # prod, rg-tyre-prod, then four non-empty values
   [ "$ENV" = prod ] && [ -n "$pw" ] && [ -n "$ip" ] && [ -n "$me" ] && [ -n "$email" ] && \
     PG_ADMIN_PASSWORD="$pw" DEPLOYER_OBJECT_ID="$me" DEV_MACHINE_IP="$ip" OWNER_ALERT_EMAIL="$email" \
     az deployment group what-if -g $RG -p infra/platform.$ENV.bicepparam
   ```

   The `ENV` guard matters here: in a shell left on staging, this block and
   the apply below would set staging's admin password to a new one.

   Read every line of the what-if (TYRE-402) before the apply:
   - `psql-tyre-prod` shows `backupRetentionDays` 30, `geoRedundantBackup`
     `Enabled`, and `maintenanceWindow` with `customWindow` `Enabled`,
     `dayOfWeek` 0, `startHour` 0 and `startMinute` 0.
   - The two `CanNotDelete` locks are listed, `lock-psql-tyre-prod` and
     `lock-sttyreprod`.
   - The AcrPull assignment for `id-tyre-api-prod` is a Create in
     `rg-tyre-staging`, on `crtyrestaging`.
   - `kv-tyre-api-prod` and its two role assignments, the API identity's
     Key Vault Secrets User and your Secrets Officer, are Creates in
     `rg-tyre-prod`.
   - The role definition `TyrePlatform deploy prod` and its assignment to
     `id-tyre-deploy-prod` are Creates in `rg-tyre-prod` (TYRE-438).
   - `ag-tyre-owner` and `alert-tyre-daily-job-prod` are Creates in
     `rg-tyre-prod` (TYRE-371). The rule's query reads a table that appears
     only once step 7's API first logs, and Azure disables a rule whose
     query fails for a week, so reach step 7 within the week or apply this
     template again after it, which enables the rule.
   - Every other line is a Create, apart from two Ignores for what steps 1
     and 2 made: `log-tyre-prod` and `id-tyre-deploy-prod`. The first apply,
     before TYRE-371, listed 19 Creates. Stop on any Delete or Modify, and on
     any Create outside `rg-tyre-prod` other than that AcrPull assignment.

   A later re-apply is read the way staging's step 4 says. Then apply:

   **Geo-redundant backup is fixed at this apply. Changing it later means
   rebuilding the server.**

   ```bash
   [ "$ENV" = prod ] && [ -n "$pw" ] && [ -n "$ip" ] && [ -n "$me" ] && [ -n "$email" ] && \
     PG_ADMIN_PASSWORD="$pw" DEPLOYER_OBJECT_ID="$me" DEV_MACHINE_IP="$ip" OWNER_ALERT_EMAIL="$email" \
     az deployment group create -g $RG -n platform-$(date +%Y%m%d%H%M) \
       -p infra/platform.$ENV.bicepparam -o none
   unset email
   az postgres flexible-server parameter show -g $RG -s $PG -n azure.extensions --query value -o tsv
   ```

   Expect `PGCRYPTO,BTREE_GIST` (order may differ). Keep `pw` in this shell.
   The first apply took under seven minutes.

   Then run the role listing in staging's step 4 and expect its three rows,
   before step 4 puts the admin password into `kv-tyre-prod`.

4. **The admin password secret.**

   ```bash
   echo "ENV=$ENV KV=$KV pw-length=${#pw}"   # prod, kv-tyre-prod, then a non-zero length
   [ "$ENV" = prod ] && [ "$KV" = "kv-tyre-$ENV" ] && [ -n "$pw" ] && \
     az keyvault secret set --vault-name $KV -n psql-admin-password --value="$pw" -o none && \
     { [ "$(az keyvault secret show --vault-name $KV -n psql-admin-password --query value -o tsv)" = "$pw" ] \
       && echo "admin password stored and matches" && unset pw || echo "stored password differs"; }
   ```

   Expect `admin password stored and matches`. On `stored password differs`,
   stop: `pw` stays in the shell, so nothing is lost.

   `--value=` keeps its equals sign in this step and the next: about one
   generated password in 64 starts with `-`, which the CLI would read as a
   flag. On Forbidden, the Secrets Officer grant has not taken effect yet:
   wait a few minutes and re-run. If the shell was lost and `pw` with it,
   generate a new password and re-run step 3's apply block, which sets the
   admin's password to it.

5. **Migrate, then `app_login`'s secrets.** Migration 000001 creates
   `app_login`, so its password can only be set after the migrate.
   - Run **Each release** step 1, When a migrate fails' hand `up` and
     `version`, and **Each release** step 4, with `ENV=prod`, from a
     checkout of the commit step 7 will promote (`git switch --detach
     <sha>`), but leave
     step 4's last paragraph, the secrets proof, for the end of this step:
     `database-url` does not exist yet, and the proof's read of it fails.
     Nothing is dropped and no tenant is created.
   - Then set `app_login`'s password as `tyreadmin`. psql interpolates
     `:'apppw'` only on stdin, never inside `-c`, so the statement is piped
     in. Each write runs only if the one before it succeeded:

   ```bash
   pw=$(az keyvault secret show --vault-name $KV -n psql-admin-password --query value -o tsv)
   apppw=$(python -c 'import secrets; print(secrets.token_urlsafe(32))')
   enc=$(python -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$apppw")
   echo "KV=$KV KVAPI=$KVAPI pw-length=${#pw} apppw-length=${#apppw} enc-length=${#enc}"   # kv-tyre-prod, kv-tyre-api-prod, then three non-zero lengths
   [ "$KV" = "kv-tyre-$ENV" ] && [ "$KVAPI" = "kv-tyre-api-$ENV" ] && [ -n "$pw" ] && [ -n "$apppw" ] && [ -n "$enc" ] && \
     echo "ALTER ROLE app_login PASSWORD :'apppw';" | \
     docker run --rm -i -e PGPASSWORD="$pw" postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea psql \
       "host=$PG.postgres.database.azure.com dbname=tyre user=tyreadmin sslmode=require" \
       -v ON_ERROR_STOP=1 -v apppw="$apppw" -q && \
     az keyvault secret set --vault-name $KV -n pg-app-login-password --value="$apppw" -o none && \
     az keyvault secret set --vault-name $KVAPI -n database-url \
       --value "postgres://app_login:$enc@$PG.postgres.database.azure.com:5432/tyre?sslmode=require" -o none && \
     echo "app_login's password and both secrets are set"
   unset pw apppw enc
   ```

   `database-url` names no `pool_max_conns` (PR #5's form, TYRE-23; the
   pool is the API's own, TYRE-305).

   If the block does not print its last line, re-run the whole block. A
   write that failed after the `ALTER ROLE` leaves `app_login` with a
   password the closing `unset` has thrown away, and the re-run sets a new
   one and writes both secrets again.

   Then set `app_job`'s password and `job-database-url` (The daily job,
   Production), and prove the secrets with staging's step 2 block, under
   `ENV=prod`: the three passwords in `kv-tyre-prod` and neither DSN there,
   `database-url` and `job-database-url` in `kv-tyre-api-prod`,
   `app_login f f f f`, `database-url names no pool_max_conns` and
   `database-url names psql-tyre-prod`, and the same three for `app_job`
   and `job-database-url`. This proof is not optional.
   `tyreadmin` has `rolbypassrls` true (TYRE-305 comment 13834), so an admin
   DSN in `database-url` would run the API outside RLS (CLAUDE.md rule 1).

6. **Sign-in and maintenance notices.**

   Sign-in: add production's web origin to tyre-pwa's SPA redirect URIs.
   No record says how staging's origin was added, so use the Entra admin
   center for the TyrePlatform tenant, and keep staging's origin and
   localhost. Then read the list back from the CIAM tenant:

   ```bash
   az staticwebapp show -g $RG -n stapp-tyre-$ENV --query defaultHostname -o tsv
   # add https://<that host>/ in the Entra admin center, then:
   az login --tenant 9f571f6c-5e2c-42ad-9cc2-e173ef4a0c19 --allow-no-subscriptions
   az ad app show --id 15552f43-eb78-438b-9c3d-809c5024e25e --query spa.redirectUris
   az login --tenant 9688ca2b-20f0-45ba-a560-11b5cfbde338
   az account set --subscription 5a61b832-e331-4529-95ed-ae7b07a9697d
   ```

   The list holds `http://localhost:5173/`, staging's origin and
   production's, each followed by `/` (`provision-a-user.md`, tyre-pwa).

   Maintenance notices: Azure emails a planned maintenance notice five days
   ahead through Service Health. List the subscription's activity log
   alerts and read their conditions:

   ```bash
   az monitor activity-log alert list --query "[].{name:name, rg:resourceGroup, enabled:enabled, conditions:condition.allOf}" -o json
   ```

   An enabled alert whose conditions are `category` `ServiceHealth` with
   no narrower `incidentType` than `Maintenance`, scoped to the
   subscription, already covers production's server. If none does, create
   one against `ag-tyre-owner`. Step 3's apply declares that group from
   TYRE-371 on, so the block makes no group of its own:

   ```bash
   sub=$(az account show --query id -o tsv)
   ag=$(az monitor action-group show -g $RG -n ag-tyre-owner --query id -o tsv)
   [ -n "$ag" ] && \
     az monitor activity-log alert create -g $RG -n alert-tyre-maintenance \
       --condition category=ServiceHealth and properties.incidentType=Maintenance \
       --scope "/subscriptions/$sub" --action-group "$ag" \
       --description "Azure planned maintenance, including psql-tyre-prod (NFR-AVL-003)" -o none
   ```

   The address step 3 asks for is the one staging's budget alerts go to.
   Production's own bring-up, before TYRE-371, made `ag-tyre-owner` by hand
   here with that address.

   Pass each notice for `psql-tyre-prod` to BAC at least 48 hours ahead
   (NFR-AVL-003). The server's own window is Sunday 00:00 to 01:00 UTC,
   02:00 to 03:00 SAST. A critical security update can arrive with less
   notice or none.

7. **The first release.** **Promote to production**, below, with a commit
   at or after TYRE-435's merge. Images from before TYRE-397's merge carry
   no staging record, so the deploy refuses them. An earlier commit's
   `infra/app.bicep` points production's API at `kv-tyre-prod`, where the
   API's identity holds no role, so its revision never starts.

8. **Verify and record** (TYRE-397 spec, section 5). Each of these must
   hold:
   - CI's `deploy-prod` jobs are green: the guard, staging's record, the
     gate, the bundle checks and the smoke.
   - When a migrate fails' hand `version` with `ENV=prod` shows the
     commit's highest migration, not dirty.
   - Signing in at `https://<host>/` with the staging test account shows
     "Your account is not set up" (`ACCESS_COPY` in
     `web/src/auth/actorContext.ts`), and `/api/me` answers 403 in the
     browser's network tab. Production has no tenant, so staging's
     account names one it does not have: the two environments are
     isolated.
   - The role listing in staging's step 4, under `ENV=prod`, shows exactly
     three rows: `AcrPull` on `crtyrestaging`, `Key Vault Secrets User` on
     `kv-tyre-api-prod`, and `Storage Blob Data Contributor` on the `photos`
     container of `sttyreprod`.
   - The deploy identity's listing in staging's step 4, under `ENV=prod`,
     shows its custom role on `rg-tyre-prod` and `AcrPull` on
     `crtyrestaging`, and nothing else.
   - The NFR-BAK settings read live:

   ```bash
   az postgres flexible-server show -g $RG -n $PG --query "{retention: backup.backupRetentionDays, geo: backup.geoRedundantBackup, window: maintenanceWindow}" -o json
   az storage account blob-service-properties show --account-name sttyre$ENV -g $RG --query "{versioning: isVersioningEnabled, blobDays: deleteRetentionPolicy.days, containerDays: containerDeleteRetentionPolicy.days}" -o json
   az lock list -g $RG -o table
   az containerapp show -g $RG -n ca-api-$ENV --query properties.template.scale.minReplicas -o tsv
   ```

   Expect retention 30, geo `Enabled` and the window `Enabled`, 0, 0, 0,
   which the portal's Maintenance blade shows as Sunday 00:00 UTC; then
   `true`, 30 and 30; then two `CanNotDelete` locks; then `1`.

   Then record the first row (Each release step 5, `ENV=prod`).

## The daily job (TYRE-371)

`caj-daily-<env>` runs `api job daily` at 22:15 UTC, 00:15 in South Africa,
as `app_job` through `job-database-url` in `$KVAPI` (ADR-0025).
`infra/app.bicep` names that secret, so a release fails while it is
missing. `alert-tyre-daily-job-<env>` in `infra/platform.bicep` emails the
owner when no run has written its `daily_job_succeeded` line in 26 hours:
a run that failed after its retry, never started or logged nothing.

**Staging, just before the merge.** The secret has to exist before the
merge's deploy, and the role it names does not exist until staging migrates
after the merge, so the password is written to the vault now and set
on the role later. Just before, and not earlier, because until the merge
`develop`'s vault proof (bring-up step 2) expects `database-url` alone:

```bash
jobpw=$(python -c 'import secrets; print(secrets.token_urlsafe(32))')
enc=$(python -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$jobpw")
echo "ENV=$ENV KV=$KV KVAPI=$KVAPI jobpw-length=${#jobpw} enc-length=${#enc}"   # the environment, its two vaults, then two non-zero lengths
[ "$KV" = "kv-tyre-$ENV" ] && [ "$KVAPI" = "kv-tyre-api-$ENV" ] && [ -n "$jobpw" ] && [ -n "$enc" ] && \
  az keyvault secret set --vault-name $KV -n pg-app-job-password --value="$jobpw" -o none && \
  az keyvault secret set --vault-name $KVAPI -n job-database-url \
    --value "postgres://app_job:$enc@$PG.postgres.database.azure.com:5432/tyre?sslmode=require" -o none && \
  echo "pg-app-job-password and job-database-url are set"
unset jobpw enc
```

If the block does not print its last line, re-run the whole block. The DSN
names no `pool_max_conns`: the job sets its pool of 2 in code (ADR-0005,
2026-11-18 amendment).

**Staging, after the merge's deploy is green.**

1. **Migrate to 000063** with When a migrate fails' hand `up`, then
   **Each release** step 4, which reads `app_job` and
   the listing; leave the vault proof's `app_job` lines for step 2.
2. **`app_job`'s password**, set as `tyreadmin` from
   `pg-app-job-password`, as Production bring-up step 5 sets `app_login`'s.
   psql interpolates `:'jobpw'` only on stdin, never inside `-c`:

   ```bash
   pw=$(az keyvault secret show --vault-name $KV -n psql-admin-password --query value -o tsv)
   jobpw=$(az keyvault secret show --vault-name $KV -n pg-app-job-password --query value -o tsv)
   echo "KV=$KV pw-length=${#pw} jobpw-length=${#jobpw}"   # the owner's vault, then two non-zero lengths
   [ "$KV" = "kv-tyre-$ENV" ] && [ -n "$pw" ] && [ -n "$jobpw" ] && \
     echo "ALTER ROLE app_job PASSWORD :'jobpw';" | \
     docker run --rm -i -e PGPASSWORD="$pw" postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea psql \
       "host=$PG.postgres.database.azure.com dbname=tyre user=tyreadmin sslmode=require" \
       -v ON_ERROR_STOP=1 -v jobpw="$jobpw" -q && \
     echo "app_job's password is set"
   unset pw jobpw
   ```

   Then run bring-up step 2's block and expect its `app_job` lines.
3. **The platform template**, bring-up step 4: its what-if first, which
   lists two Creates on staging, `ag-tyre-owner` and
   `alert-tyre-daily-job-staging`, and nothing else; then its apply, typing
   the alert address the first time.
4. **The alert fires, then resolves.** No success line exists yet, so the
   alert's email arrives within the hour of the apply: the proof that it
   works. Then start a run by hand and list its executions until the
   newest reads `Succeeded`:

   ```bash
   az containerapp job start -g $RG -n caj-daily-$ENV -o none
   az containerapp job execution list -g $RG -n caj-daily-$ENV \
     --query "[].{name:name, status:properties.status, start:properties.startTime}" -o table
   ```

   Run **The read** below and expect a `daily_job_started` and a
   `daily_job_succeeded` line. The "resolved" email follows in about two
   hours: an hourly rule resolves only once its condition has gone unmet
   for two evaluations
   (learn.microsoft.com/azure/azure-monitor/alerts/alerts-create-log-alert-rule,
   Automatically resolve alerts).
5. **Next morning**, run The read again with `ago(12h)` in place of
   `ago(2h)` and expect the 22:15 UTC run's two lines.

**Production, at its next promotion.** That promotion is of a commit from
before TYRE-434, run by the runbook as that commit has it, so production
migrates by hand before the push and the order is plain (Promote to
production step 2). On the `$sha` checkout, under `ENV=prod`: When a
migrate fails' hand `up`; the "just before the merge" block
and step 2 above; bring-up step 4's what-if and apply, where
`ag-tyre-owner` may read as a Modify; then Promote to production from
step 3. Each must succeed before the next, since the promotion's deploy
fails on a missing `job-database-url`. The alert fires until the first run
at 22:15 UTC, or a hand start as in step 4, writes its success line.

**The read.** The last two hours of the job's lines, parsed as the alert
parses them:

```bash
wsid=$(az monitor log-analytics workspace show -g $RG -n log-tyre-$ENV --query customerId -o tsv)
az monitor log-analytics query -w "$wsid" -o table --analytics-query "ContainerAppConsoleLogs_CL | where TimeGenerated > ago(2h) | extend entry = parse_json(Log_s) | where tostring(entry.job) == 'daily' | project TimeGenerated, event = tostring(entry.event), tenants = entry.tenants, created = entry.created, failed_tenants = entry.failed_tenants, step = entry.step, sqlstate = entry.sqlstate, error_type = entry.error_type | order by TimeGenerated asc"
```

A failure line names its tenant, step and SQLSTATE or Go type, never the
error's text (NFR-PRV-007). Lines reach the workspace a few minutes after
they are written.

## The API error alert (TYRE-507)

The API writes one `request` line per request and tags every line a request
writes with its `request_id`, which it also returns as `X-Request-Id`. A
handler's panic answers the envelope's 500 and is logged. A rule,
`alert-tyre-api-errors-<env>`, emails the owner within minutes of any
`ERROR` line from `ca-api-<env>` (NFR-OBS-001, NFR-OBS-003,
`docs/architecture.md`, Observability). It emails the group `ag-tyre-owner`
that The daily job made, and it needs no new input.

Run these on staging, in order, once the merge's deploy is green. Every
command below reads `ENV` and `RG` from a shell that ran **Before anything**.

1. **The request id reaches the log.** This is the only proof that `serve()`
   installs `reqlog`'s handler and that the ingress passes the header
   through. No Go test reaches `serve()`, which reads the environment and
   connects to the database before it serves, so the gap between the merge
   and this step is known.

   ```bash
   fqdn=$(az containerapp show -g $RG -n ca-api-$ENV --query properties.configuration.ingress.fqdn -o tsv)
   echo "fqdn=$fqdn"   # must be non-empty
   curl -s -o /dev/null -D - "https://$fqdn/api/me" | grep -i '^x-request-id'   # X-Request-Id: <uuid>
   ```

   After a few minutes for ingestion, part 4's query by that id shows two
   lines carrying it: a `request` line with `status` 401 and `route`
   `/api/*`, and `refusing an unidentified request`.

   - **If the header is missing**, first check that `/readyz`'s `sha` is the
     merge's: an older build sends none. If the `sha` is right, the ingress
     dropped the header. Stop, and post the headers on TYRE-507.
   - **If the query by the id finds nothing after ten minutes**, read the
     newest `request` line with `route` `/api/*` and `status` 401 from that
     minute. A `request_id` that differs from the header means the ingress
     rewrote the header. No `request_id` at all means `serve()` did not
     install the handler. Either stops: post the output on TYRE-507.
2. **The platform apply.** Bring-up step 4's block in what-if form first.
   Beyond staging's noise list, expect exactly one Create,
   `alert-tyre-api-errors-staging`; anything else stops. Then bring-up
   step 4's apply.
3. **Fire it once on staging.** The check makes a revision that fails at
   startup, so the live revision keeps serving while one `ERROR` line is
   written.
   1. Read what serves, and write down the `sha` and `revision`:

      ```bash
      fqdn=$(az containerapp show -g $RG -n ca-api-$ENV --query properties.configuration.ingress.fqdn -o tsv)
      live=$(az containerapp show -g $RG -n ca-api-$ENV --query properties.latestReadyRevisionName -o tsv)
      echo "fqdn=$fqdn live=$live"   # both must be non-empty
      curl -s "https://$fqdn/readyz"; echo   # note its sha and revision
      ```
   2. Make a revision that fails at startup:

      ```bash
      [ "$ENV" = staging ] && az containerapp update -g $RG -n ca-api-$ENV \
        --set-env-vars TRUSTED_PROXY_HOPS=not-a-number \
        --revision-suffix t507-bad-$(date +%m%d%H%M) -o none
      ```
   3. Confirm the live revision still serves, by `/readyz`'s `revision` and
      `latestReadyRevisionName`, never by `trafficWeight`
      (`docs/lessons.md`, 2026-10-11). The listing shows the new revision
      failing:

      ```bash
      curl -s "https://$fqdn/readyz"; echo   # revision still the one written down
      az containerapp revision list -g $RG -n ca-api-$ENV \
        --query "[].{name:name, active:properties.active, running:properties.runningState, health:properties.healthState}" -o table
      ```
   4. Read the bad revision's line with part 4's query, which shows `msg`
      `parsing TRUSTED_PROXY_HOPS` at level `ERROR`.
   5. Wait for the alert's email, within about 15 minutes of the line.
   6. Set the variable back, and poll until `latestReadyRevisionName` is the
      new revision and `/readyz` names it with the `sha` written down in
      step 1:

      ```bash
      [ "$ENV" = staging ] && az containerapp update -g $RG -n ca-api-$ENV \
        --set-env-vars TRUSTED_PROXY_HOPS=1 \
        --revision-suffix t507-good-$(date +%m%d%H%M) -o none
      az containerapp show -g $RG -n ca-api-$ENV --query properties.latestReadyRevisionName -o tsv
      curl -s "https://$fqdn/readyz"; echo   # the new revision, the sha written down in step 1
      ```
   7. The "resolved" email follows once the line has left the 15-minute
      window and the rule's next evaluations find none: allow the hour
      (learn.microsoft.com/azure/azure-monitor/alerts/alerts-create-log-alert-rule,
      Automatically resolve alerts).
4. **The read.** The last two hours of the API's `ERROR` lines, parsed as the
   alert parses them:

   ```bash
   wsid=$(az monitor log-analytics workspace show -g $RG -n log-tyre-$ENV --query customerId -o tsv)
   echo "wsid=$wsid"   # must be non-empty
   az monitor log-analytics query -w "$wsid" -o table --analytics-query "ContainerAppConsoleLogs_CL | where TimeGenerated > ago(2h) | where ContainerAppName_s == 'ca-api-$ENV' | extend entry = parse_json(Log_s) | where tostring(entry.level) == 'ERROR' | project TimeGenerated, msg = tostring(entry.msg), request_id = tostring(entry.request_id), route = tostring(entry.route), status = entry.status, sqlstate = tostring(entry.sqlstate), constraint = tostring(entry.constraint), error_type = tostring(entry.error_type), panic_type = tostring(entry.panic_type), panic = tostring(entry.panic) | order by TimeGenerated asc"
   ```

   The lines of one request, by the id from its `X-Request-Id` header or an
   `ERROR` line above:

   ```bash
   rid=<the request id>
   az monitor log-analytics query -w "$wsid" -o table --analytics-query "ContainerAppConsoleLogs_CL | where TimeGenerated > ago(2h) | where ContainerAppName_s == 'ca-api-$ENV' | extend entry = parse_json(Log_s) | where tostring(entry.request_id) == '$rid' | project TimeGenerated, level = tostring(entry.level), msg = tostring(entry.msg), route = tostring(entry.route), status = entry.status | order by TimeGenerated asc"
   ```

   Besides a 500, these fire the alert:
   - a startup that fails;
   - an identity provider configured wrongly;
   - the after-event exception pass failing;
   - a handler's panic (`handler panicked`). A panic above that net, in the
     request line's own middleware, is recovered by net/http, which drops
     the connection, logs `http: panic serving` at `INFO` and serves on. A
     panic outside any request, or a Go fatal error, writes plain text, not
     JSON, and ends the process. The alert counts neither;
   - the bearer key set's background refresh failing (`Failed to refresh HTTP
     JWK Set from remote HTTP resource.`, written by keyfunc and carrying no
     `request_id`). A transient failure sends two emails, fired and then
     resolved. One that persists is the only line a key-set outage writes.

   A client that goes away fires nothing. One that stops reading a response
   is logged as `writing response` at `WARN`. One that leaves before the
   answer, a dropped connection or the phone's own deadline, is logged at
   `WARN` with `client_left` and answered `499`. A request the server
   stalls on is not one of these: the API ends its own work 8 seconds
   after a request's body has arrived, below the phone's 10, and 20 seconds
   after for a photograph's upload, so a database that does not answer is a
   `500` and fires the alert. A slow uplink is not: the time a body takes
   to arrive is not counted. That bound does not promise an answer before
   the phone gives up. A slow body, a `COMMIT` that takes up to its own 2
   seconds, or the after-event exception pass of up to 3 seconds can take
   a request past 10, and a stall that follows a slow body can then read
   as a `499`; the next request that meets the stall alerts. A `COMMIT`
   still running at its 2 seconds is ended and answered `500`, and alerts,
   though the database may have made it durable: a write an office user
   saw fail that way may be there, so look before sending it again. A
   photograph store write that fails, the store down or the upload
   abandoned, is logged as `writing a photograph to the store` at `WARN`
   and answered `503`, as a dependency is, and fires nothing either. The
   request line and the actor transaction's 500 lines (`actor setup
   failed`, `actor transaction failed`) carry neither the error's text nor
   a person (NFR-PRV-007). Other lines can carry more: the identity provider's
   `ERROR` line carries the client address and both issuers, and keyfunc's
   refresh line is the library's own text. Lines reach the workspace a few
   minutes after they are written.
5. **Production.** The template applies whole, so `alert-tyre-api-errors-prod`
   is a Create in the first production platform apply run from a commit that
   carries TYRE-507. It sits beside whatever that apply's own step expects,
   and is accepted there. No firing check runs on production.

## Photographs' storage role (TYRE-152)

The API writes and reads photographs as its own identity, through
`Storage Blob Data Contributor` on the `photos` container (`photosForApi`
in `infra/platform.bicep`, ADR-0026). The release that carries TYRE-152
takes these steps on staging, and again on production at its next
promotion, in this order:

1. Merge, and migrate to 000070 by hand with When a migrate fails' hand
   `up`; on production, at its catch-up promotion (Promote to production
   step 2).
2. The deploy. Its "API identity's roles" step notes that the storage row
   is missing and passes. Until the role holds, every photograph upload
   and read answers 503, and phones keep their photographs; nothing queues
   one before the capture slice's photo step.
3. The owner applies `infra/platform.bicep` (bring-up step 4's apply
   block). Its what-if shows one Create, the role assignment on the
   `photos` container. On staging it also shows the eight Modifies of the
   noise list in bring-up step 4 that predate this role.
4. Restart the API's revision, so its startup probe runs again:

   ```bash
   rev=$(az containerapp show -g $RG -n ca-api-$ENV --query properties.latestRevisionName -o tsv)
   echo "rev=$rev"   # must be non-empty
   [ -n "$rev" ] && az containerapp revision restart -g $RG -n ca-api-$ENV --revision "$rev" -o none
   ```

5. Read the probe's line from the new run's log:

   ```bash
   wsid=$(az monitor log-analytics workspace show -g $RG -n log-tyre-$ENV --query customerId -o tsv)
   az monitor log-analytics query -w "$wsid" -o table --analytics-query "ContainerAppConsoleLogs_CL | where TimeGenerated > ago(30m) | extend entry = parse_json(Log_s) | where tostring(entry.msg) == 'photo store probe' | project TimeGenerated, result = tostring(entry.result), status = entry.status, code = tostring(entry.code) | order by TimeGenerated desc"
   ```

   `answered` with status 404 means the endpoint, the identity and the
   role all work; the API logs it only for the code `BlobNotFound`, so the
   line carries no code and its `code` column reads empty. A role
   takes some minutes to reach the store, so `refused` with a 403 straight
   after the apply means wait ten minutes, restart and read again; a 403
   `refused` that persists means the role is missing. `refused` with a 404
   and another code, such as `ContainerNotFound`, means the URL names no
   container the store holds. `unreachable` names a network or
   configuration fault. Lines reach the workspace a few minutes after they
   are written.

Never apply the role before this PR's deploy: the `deploy-roles.sh` that
ships before it refuses a deploy that finds a row outside its two, so an
early role fails any deploy that runs before this one.

## The migration job (TYRE-434)

Every deploy migrates through `caj-migrate-<env>` before the API's template
applies (ADR-0028). The job runs as `id-tyre-migrate-<env>`, which the
platform template declares, so each environment takes one platform apply
before its first deploy that carries TYRE-434. Without it that deploy fails
at "Apply the migrate template" or "Migrate", before anything changes, and
the environment stays on its old image until the apply is done and the
failed jobs are re-run.

Run it once per environment:

- **Staging:** from a clean checkout of TYRE-434's branch head, before the
  merge, once stage 5 shows nothing open.
- **Production:** before the push of the first promotion that carries
  TYRE-434, from a checkout of that commit.

1. **What-if.** Bring-up step 4's block in what-if form. Beyond its noise
   list, expect exactly: Creates of `id-tyre-migrate-<env>`, its `AcrPull`
   on `crtyrestaging` (deployment `acr-pull-migrate-<env>` in
   `rg-tyre-staging`) and its `Key Vault Secrets User` on `kv-tyre-<env>`,
   and a Modify of `TyrePlatform deploy <env>` that adds
   `Microsoft.App/jobs/start/action` and changes its description. From a
   commit that carries TYRE-507 that includes a Create of
   `alert-tyre-api-errors-<env>` when no earlier apply made it, read as
   The API error alert says. Anything else stops: read it before applying.
2. **Apply.** Bring-up step 4's apply block, then its two listings.
3. **The migration identity's roles:**

   ```bash
   mgid=$(az identity show -g $RG -n id-tyre-migrate-$ENV --query principalId -o tsv)
   echo "mgid=$mgid"   # must be non-empty
   [ -n "$mgid" ] && az role assignment list --assignee-object-id "$mgid" --all --include-groups \
     --query "[].{role:roleDefinitionName, scope:scope}" -o table
   ```

   Expect exactly two rows: `AcrPull` on `crtyrestaging` and
   `Key Vault Secrets User` on `kv-tyre-<env>`. Any other row stops: this
   identity reads the admin password, which bypasses RLS (rule 1).
4. **Wait ten minutes**, as Narrowing the deploy identity step 4 does: the
   deploy's first migrate needs the Secrets User role live.
5. **The first deploy is the proof.** On staging, the merge's own deploy,
   which applies 000074 through the job; on production, the promotion's
   `deploy-prod` jobs. A green "Migrate" step shows what only Azure can:
   the database firewall admits the job (`AllowAzureServices`), the Key
   Vault reference resolves for the new identity, and the job's start
   returns an execution name whose statuses are the ones
   `scripts/deploy-migrate.sh` knows. A red one goes to When a migrate
   fails.
6. **Post on TYRE-434** the what-if's extra lines and the run's link.
   Close-out adds any new noise to bring-up step 4's list.

## When a migrate fails

The deploy's "Migrate" step prints one `::error::` line. It names the
execution, its status and the query that reads its log in
`log-tyre-<env>`. Run that query as The daily job's The read runs its
own, with the line's query in place of The read's:

```bash
wsid=$(az monitor log-analytics workspace show -g $RG -n log-tyre-$ENV --query customerId -o tsv)
az monitor log-analytics query -w "$wsid" -o table --analytics-query "<the query from the ::error:: line>"
```

Lines reach the workspace a few minutes after they are written. Nothing
in the deploy forces a version, retries a failed migrate or runs a down
migration.

- **What has changed.** While "Migrate" runs or after it fails, nothing
  else has: no revision, no web. Cancelling the run frees the deploy group,
  so a rollback dispatch can run (NFR-MNT-006), but the execution keeps
  running until it ends or reaches its 30-minute `replicaTimeout`, and
  whatever it leaves is the schema the rollback meets.
- **A lock it could not take** leaves the version clean: another execution
  held it. Re-run the failed jobs once that one has ended.
- **What the log holds.** Staging's holds `migrate`'s full output.
  Production's holds only `migrate-entry: up exited <n>` and
  `migrate-entry: version <v>`, because a failed statement's error can
  quote a row (NFR-PRV-007). To read production's error, judge what the
  failed file left first, force the version back, then run the hand `up`
  below from your own terminal, where the text goes to that terminal only.

A failed file leaves the version dirty, and every later deploy to that
environment stops at "Migrate" until it is cleared. On staging that means
every merge's deploy is red until the fix lands, which is the intended
stop. The fix depends on where the file failed:

- **On staging, a file no environment has applied.** A revert pull request
  removes the pair from `develop`. Read the job's log, confirm the failed
  file left nothing behind, and force the version back to the one before
  it with the hand `force` below. The revert's own deploy then migrates
  nothing and goes green, and the corrected migration comes back as a new
  pull request. Removing the pair does not break `db/CLAUDE.md`'s rule,
  which protects a migration that has run somewhere: this one ran nowhere,
  and the hook blocks an edit, not a revert.
- **On production, a file staging applied.** The file stays, because
  staging holds it, and the cause is data only production has. Decide
  between repairing that data and running the deploy again, and taking the
  release back. Either way you clear the dirty flag by hand; this runbook
  does not choose for you.

**The hand commands.** These are the recovery tool, and the hand migrate
of every one-time record above. Run Each release step 1 first, from a
checkout of the commit whose migrations you mean (`git switch --detach
<sha>`). The image is the one `docker-compose.yml`, `ci.yml` and
`db/migrate.Dockerfile` pin, and Renovate moves all four together. The
password reaches the container as `PGPASSWORD`, as it reaches the job, and
the URL carries none:

```bash
pw=$(az keyvault secret show --vault-name $KV -n psql-admin-password --query value -o tsv)
echo "pw-length=${#pw}"   # must be non-zero
[ -n "$pw" ] && PGPASSWORD="$pw" docker run --rm -e PGPASSWORD -v "$(pwd)/db/migrations:/migrations" \
  migrate/migrate:v4.20.1@sha256:76cc2074cb6642631f34a898ced71e6aeaa6b1a4d78c4daa743275a22e0c5be7 \
  -path=/migrations -database "postgres://tyreadmin@$PG.postgres.database.azure.com:5432/tyre?sslmode=require" version
unset pw
```

`version` prints the version, with `(dirty)` after a failed file. For
`force <N>`, which sets the version to `N` and clears the dirty flag
without running anything, and for `up`, which applies every file above
the version, run the same block with `force <N>` or `up` in place of
`version`, then `version` again. A `force` is a decision, never a reflex:
make it only once you know what the failed file left.

## Each release

Every deploy migrates its environment first, from the image built from
the commit it deploys (ADR-0028, The migration job). Run these steps once
the deploy is green. Staging runs them from the repo root on a clean
checkout of the `develop` commit its deploy ran, never from a feature
branch; production from a checkout of exactly the commit promoted (Promote
to production). Step 3 compares the version with that checkout's
`db/migrations`, so the checkout must be the deployed commit.

Migrations are never applied before the merge. A migration stays editable
on its feature branch, so a review fix, a renumbering on rebase or an
abandoned PR would leave an environment at a version `develop` never had.

1. **The database is running, and the firewall admits you.** Step 4's
   queries and the hand commands of When a migrate fails need it.

   ```bash
   [ "$(az postgres flexible-server show -g $RG -n $PG --query state -o tsv)" = Stopped ] \
     && az postgres flexible-server start -g $RG -n $PG -o none
   ip=$(curl -s https://api.ipify.org)
   az postgres flexible-server firewall-rule show -g $RG -s $PG -n AllowDevMachine --query startIpAddress -o tsv
   echo "your IP: $ip"
   ```

   If the rule's IP differs from yours, update it:

   ```bash
   [ -n "$ip" ] && az postgres flexible-server firewall-rule update -g $RG -s $PG -n AllowDevMachine \
     --start-ip-address "$ip" --end-ip-address "$ip"
   ```

2. **The deploy migrated.** The run's "Migrate" step is green. If it is red,
   go to When a migrate fails; nothing below runs until it is cleared.

3. **The version is the head, and clean.** Read it from the API:

   ```bash
   fqdn=$(az containerapp show -g $RG -n ca-api-$ENV --query properties.configuration.ingress.fqdn -o tsv)
   echo "fqdn=$fqdn"   # must be non-empty
   [ -n "$fqdn" ] && curl -s --max-time 30 "https://$fqdn/readyz"; echo
   bash scripts/migration-head.sh db/migrations
   ```

   Expect `"schemaVersion":<n>,"schemaDirty":false,"schemaHead":<n>`, with
   `<n>` the number the last line prints. Stop on a difference, on
   `schemaDirty` true or on a `null`, and go to When a migrate fails.
   Staging scales to zero, so a first read that times out is a cold start:
   read again.

   An answer with no `schemaVersion` key at all comes from an image that
   predates TYRE-434. Read the version with When a migrate fails' hand
   `version` instead, after step 1, or take it from the release table's
   last row for that environment, and say which you used.

4. **The 000051, 000054, 000061, 000062 and 000063 checks, and both DSNs** (TYRE-368 comment 13439, TYRE-299, TYRE-472, TYRE-99, TYRE-371), run once the deploy is green. As `tyreadmin`:

   ```bash
   pw=$(az keyvault secret show --vault-name $KV -n psql-admin-password --query value -o tsv)
   docker run --rm -e PGPASSWORD="$pw" postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea psql \
     "host=$PG.postgres.database.azure.com dbname=tyre user=tyreadmin sslmode=require" -At \
     -c "SELECT proowner::regrole, proacl FROM pg_proc WHERE oid = 'app.refresh_governing_tread()'::regprocedure;" \
     -c "SELECT has_function_privilege('app_login', 'app.refresh_governing_tread()', 'EXECUTE');" \
     -c "SELECT has_any_column_privilege('app_login', 'app.threshold_policy', 'UPDATE');" \
     -c "SELECT rolsuper, rolbypassrls, rolcanlogin, rolcreaterole, rolcreatedb, rolreplication FROM pg_roles WHERE rolname = 'app_writer';" \
     -c "SELECT p.proname, p.proowner::regrole, p.prosecdef, p.proacl FROM pg_proc p WHERE p.oid IN ('app.start_trip(uuid,uuid,uuid[])'::regprocedure, 'app.end_trip(uuid)'::regprocedure, 'app.nominate_for_task(uuid,uuid)'::regprocedure, 'app.mark_code_on_sidewall(uuid,uuid,date)'::regprocedure) ORDER BY p.proname;" \
     -c "SELECT has_any_column_privilege('app_login', 'app.trip', 'INSERT'), has_any_column_privilege('app_login', 'app.trip', 'UPDATE'), has_any_column_privilege('app_login', 'app.inspection_task_nomination', 'INSERT');" \
     -c "SELECT rolsuper, rolbypassrls, rolcanlogin, rolcreaterole, rolcreatedb, rolreplication FROM pg_roles WHERE rolname = 'app_job';" \
     -c "SELECT p.proowner::regrole, r.rolsuper OR r.rolbypassrls, p.prosecdef, p.proacl FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner WHERE p.oid = 'app.active_tenant_ids()'::regprocedure;" \
     -c "SELECT has_function_privilege('app_login', 'app.active_tenant_ids()', 'EXECUTE');" \
     -c "SELECT count(*) FROM app.tenant WHERE state = 'ACTIVE';"
   unset pw
   ```

   The first ACL holds only the owner's entry, and the second and third
   queries return `f`. The third reads `has_any_column_privilege` so a
   column-level grant fails it too, as suite check 4 does. The last three are
   000061's and 000062's, and print exactly:

   ```text
   f|f|f|f|f|f
   end_trip|app_writer|t|{app_writer=X/app_writer,app_rw=X/app_writer}
   mark_code_on_sidewall|app_writer|t|{app_writer=X/app_writer,app_rw=X/app_writer}
   nominate_for_task|app_writer|t|{app_writer=X/app_writer,app_rw=X/app_writer}
   start_trip|app_writer|t|{app_writer=X/app_writer,app_rw=X/app_writer}
   f|f|f
   ```

   `app_writer` bypasses no row security and cannot log in, it owns the
   four write-list definers, which only it and `app_rw` execute, and
   `app_login` writes neither table raw (ADR-0024). Anything else stops the
   release.

   The four after them are 000063's, and print exactly this, with `<n>`
   the count of ACTIVE tenants:

   ```text
   f|f|t|f|f|f
   tyreadmin|t|t|{tyreadmin=X/tyreadmin,app_job=X/tyreadmin}
   f
   <n>
   ```

   `app_job` logs in and bypasses no row security; the listing is a definer
   only it and its owner execute, and `app_login` may not. The `t` after
   `tyreadmin` is what lets the listing see any tenant: an `f` there means
   the owner stopped bypassing row security, the function returns nothing,
   and the job visits nobody with every run green (ADR-0021, ADR-0025).
   Then read the listing as `app_job`, through `job-database-url`'s own DSN:

   ```bash
   dsn=$(az keyvault secret show --vault-name $KVAPI -n job-database-url --query value -o tsv)
   docker run --rm -e DSN="$dsn" postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea sh -c \
     'psql "$DSN" -At -c "SELECT current_user, count(*) FROM app.active_tenant_ids();"'
   unset dsn
   ```

   Expect `app_job|<n>`, the same `<n>`. That proves the secret reaches the
   function. It cannot show a lost bypass, since `app.tenant` is under
   forced row security and the administrator's own count would read zero
   too; the owner's `t` above is that check. Anything else stops the
   release. On the release that carries TYRE-371, this read waits for The
   daily job's step 2.

   Then run the block of One-time bring-up: staging, step 2, under this
   `ENV`, and expect what it lists. Every release proves `database-url`
   again, because a hand rotation to the admin's DSN would run the API
   outside RLS (CLAUDE.md rule 1) with every gate green.

5. **Record the release** in the release table on Confluence page 10682399
   (U118): date, environment, image, the schema version and dirty flag
   step 3 read, who ran it. Production runs its image by digest (U140), so its row also
   names the promoted commit. The image, read live:

   ```bash
   az containerapp show -g $RG -n ca-api-$ENV --query "properties.template.containers[0].image" -o tsv
   ```

6. **Optional, on the release that carries 000068: raise the exception
   records** (TYRE-243). A record is raised by the pass after an event, or
   by the daily job, so until one of them runs the exceptions list and the
   dashboard's count read zero. Once this release's image is live, which
   is once the deploy is green, start the daily job once by hand, as The
   daily job does:

   ```bash
   az containerapp job start -g $RG -n caj-daily-$ENV -o none
   ```

   A start before the image is live runs the old image, whose job has no
   exception step, and raises nothing.

The suite (`db/tests/004_tests.sql`) never runs against a deployed
environment (TYRE-374, U92).

## Promote to production

The deploy migrates production first and then deploys the API, and the
code production still runs copes with the newer tables for the few minutes
between (ADR-0028). The deploy refuses a commit that is not on `develop`
and an image staging did not pass, and its gate refuses a database that is
not at the image's head.

1. **Choose the commit.** `sha` is a full `develop` commit that staging ran
   green:

   ```bash
   sha=   # the full 40-character SHA
   git fetch origin
   git merge-base --is-ancestor "$sha" origin/develop && \
     git merge-base --is-ancestor origin/main "$sha" && echo "on develop and ahead of main"
   az acr repository show-tags -n crtyrestaging --repository tyre-api --query "[?@=='$sha-staging-passed']" -o tsv
   az acr repository show-tags -n crtyrestaging --repository tyre-migrate --query "[?@=='$sha-staging-passed']" -o tsv
   ```

   The first must print `on develop and ahead of main`, and the next two
   the tag `<sha>-staging-passed`, which staging's deploy writes for each
   image only in the commit's own run, after its gate and smoke pass; they
   are the checks production's deploy makes. A staging rollback writes
   none, and a commit from before TYRE-434 has no `tyre-migrate` record.
   Then, on a clean tree, `git switch --detach "$sha"`. Each release step 3
   compares the version against the current checkout's `db/migrations`, so
   every version read from here to step 2 runs on this checkout.

   Staging's version must be at or above that checkout's highest
   migration: run Each release step 3 with
   `ENV=staging; RG=rg-tyre-$ENV; PG=psql-tyre-$ENV; KV=kv-tyre-$ENV; KVAPI=kv-tyre-api-$ENV`.
   If it is below, staging's deploy did not migrate: When a migrate fails,
   on staging, first.

2. **The window and the pending pre-checks.**
   - **The release window.** A release carries a migration when this lists
     a file:

     ```bash
     git diff --name-only --diff-filter=A origin/main "$sha" -- db/migrations
     echo "SAST hour: $(( (10#$(date -u +%H) + 2) % 24 ))"
     ```

     Such a release runs outside 06:00 to 18:00 SAST (NFR-AVL-003). The
     migrate runs at step 4's approval, not at the push, so this check is
     an early warning: stop if the hour is from 6 to 17, and check again at
     the approval. A release expected to interrupt service is announced to
     BAC 48 hours ahead. A release without a migration may go out at any
     time, because Container Apps keeps the old revision serving until the
     new one is ready.
   - **Pending pre-checks.** Run any check the pull request of a pending
     migration names for before it runs on production, such as PR #268's
     two queries before 000071.
   - **The route after TYRE-434.** The first promotion after TYRE-434's
     merge is of a `develop` commit from before it, run by the runbook as
     that commit has it (`git show <sha>:docs/runbooks/environment-release.md`),
     hand migrate included, because production's three one-time records
     (The daily job, Photographs' storage role, Narrowing the deploy
     identity) are each written around a hand migrate that runs before the
     push. A later promotion, of a commit that carries TYRE-434, needs
     production at 000073 or above with those three records done and The
     migration job applied on production.
   - **Production's version.** Still on the `$sha` checkout, set
     `ENV=prod; RG=rg-tyre-$ENV; PG=psql-tyre-$ENV; KV=kv-tyre-$ENV; KVAPI=kv-tyre-api-$ENV`
     and run Each release step 3. While production runs the catch-up image,
     which has no schema fields, that is the hand read Each release step 3
     names. Stop on a dirty version, and on a version below 000073 for a
     commit that carries TYRE-434: one job run from 58 would skip the order
     the three records need. Then `git switch -`.

3. **Fast-forward `main`**, from the owner's own terminal, never through a
   pull request (ADR-0004). A pull request into `main` is closed
   automatically (TYRE-313).

   **The first promotion after TYRE-438 only**, before the push: on a clean
   tree, `git switch --detach "$sha"` (step 2 ended with `git switch -`),
   set
   `ENV=prod; RG=rg-tyre-$ENV; PG=psql-tyre-$ENV; KV=kv-tyre-$ENV; KVAPI=kv-tyre-api-$ENV`,
   run Narrowing the deploy identity steps 1 to 5, then `git switch -`.
   Step 4's deploy is that record's step 6 (U241).

   First print the SHA in the shell that ran steps 1 and 2: `echo "$sha"`.
   Then run the push with that 40-character value typed in. Git Bash:

   ```bash
   TYRE_PROMOTE=1 git push origin <sha>:main
   ```

   PowerShell:

   ```powershell
   $env:TYRE_PROMOTE='1'; git push origin <sha>:main; $env:TYRE_PROMOTE=$null
   ```

   Type the SHA, not `"$sha"`: a variable set in one shell does not exist in
   another, and an empty one turns the refspec into `:main`, a delete.
   `.githooks/pre-push` refuses a push to `main` without `TYRE_PROMOTE=1`
   and a delete always (`docs/runbooks/github-access.md`).

4. **CI on `main` migrates, then deploys production.** The `deploy-prod`
   jobs wait for the owner's approval in the run's "Review deployments"
   box, and the migrate runs at the approval, not at the push. So when the
   promotion carries a migration (step 2's `git diff` listed a file),
   approve only outside 06:00 to 18:00 SAST, rechecking the hour then
   (NFR-AVL-003). Watch the run:

   ```bash
   gh run list -R Rourke9001/TyrePlatform --branch main --commit "$sha" --workflow CI
   ```

   The `deploy-prod` jobs' migrate, gate and smoke must pass. Then run
   Each release step 4 with `ENV=prod`.

5. **Record the release** (Each release step 5, `ENV=prod`, U118).

Close-out's step 7 makes this section's reads when the owner asks, and never
writes to a database: it lists what is owed for the owner. It also hands
step 3's push and step 4's approval to the owner, since a session cannot
push `main` (`.claude/commands/close-out.md`).

**What this order rests on.** Every migration leaves the schema usable by
the image that is running, on staging as on production, since the job
migrates before the new revision serves. One that cannot, such as a
dropped or renamed column the running code reads, ships in two releases.
CI's `Migration against the serving image` job checks it on every pull
request that adds a migration, against the image of the PR's base commit,
which serves while the merge's deploy migrates staging, and, once production
is past TYRE-434, against production's too (U313). A PR whose body names its
migrations on a `Two-release change:` line passes with a warning (TYRE-508).
The gate checks that the new revision reports the database at its head
(TYRE-434).

Migration 000060 (TYRE-326, owner ruling U151, TYRE-326 comment 14041) is
the one recorded exception: it ships in one release. Production's image
from before 000060 fails three controller routes on 000060's schema, the
`vehicle_driver` INSERT behind POST `/api/vehicles/{id}/drivers`, the
`assigned_user_id` read behind GET `/api/vehicles/{id}/inspection-tasks`,
and the `create_inspection_task(uuid, uuid, date)` call behind POST
`/api/vehicles/{id}/inspection-tasks`. Production has no tenants, so no one
meets the failure. The exception covers this PR only. The rule applies
again from the moment BAC is live on production.

## Roll back

A rollback is a dispatch of **Deploy** from the repo's Actions tab with
`target` and `image_sha`:

- **Staging:** run it from `develop` with `target` staging and `image_sha`
  set to the full SHA of a commit this pipeline deployed after the TYRE-79
  merge (earlier images have no `/readyz` and fail the gate), and at or
  after TYRE-326's merge (PR #148), below, once 000060 is applied there.
  Nothing in the deploy checks the PR #148 floor, so that one is yours to
  hold.
- **Production:** run it from `main` with `target` prod and `image_sha`
  set to the full SHA of a commit on `main`, at or after TYRE-397's merge,
  that staging passed. The deploy refuses any other: a dispatch from another
  branch, a commit `main` never had, or an image with no staging-passed record
  (`scripts/deploy-guard.sh` :55, :92, :120). TYRE-326's floor (PR #148),
  below, applies once 000060 is applied there; the deploy does not check it,
  so it is yours to hold. Record it as a rollback in the release table
  (Each release step 5).

Either redeploys that image under the branch's current template, and
rebuilds the web from that commit too; a template change that must be
undone is a revert on `develop`, promoted for production. A rollback runs
no migration job and no down migration, so the schema stays at head, and
an old image must tolerate it. Its gate runs in rollback mode: the new
revision must report the database at or above its image's head and clean,
and an image from before TYRE-434, which reports no schema fields, passes
with a notice. Every floor below stays yours to hold.

Once 000060 is applied to a target, that target's floor is TYRE-326's merge
(PR #148) for good: a rollback runs no down migration, so 000060's drops and
its revoke stay, and an image from before the merge fails three controller
routes on that schema (What this order rests on names them). The deploy's
smoke does not exercise those routes. Production has been past 000060 since
its catch-up promotion on 14 Dec 2026 (TYRE-321), so the floor holds there
too.

A rollback to an image from before TYRE-371 applies today's template, and
with it `caj-daily-<env>`, with that image. Its `main` ignores `job daily`
and starts a server, which runs until the job's `replicaTimeout`, fails,
is retried and fails again, so the daily job's alert fires each night
until the rollback ends. That alert is expected for this case.

Re-running an old run never rolls back (TYRE-403). A re-run whose commit
is no longer its branch's head is refused, and going back is only by this
dispatch.

"Re-run failed jobs" on the `web` job alone may not find the `web-dist`
artifact an earlier attempt's `web-build` uploaded (TYRE-438 spec, section
7). If its download step fails, use "Re-run all jobs", which the guard
admits while the commit is its branch's head.

A rollback to a commit from before TYRE-51 ships a web with no `config.json`
handling. That web calls a relative `/api` and 404s, and the web job's smoke
fails, since the commit has no `scripts/deploy-smoke.sh`. This is accepted
while nobody signs in to staging (TYRE-51 spec, What the owner does after
merge).
