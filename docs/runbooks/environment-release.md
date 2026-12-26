# Release an environment

How to release staging and production, roll back, recover a failed migration, apply the
platform template and read the logs. ADR-0017 and ADR-0028 say why it works this way.
`environment-bring-up.md` builds an environment from nothing, or resets staging's database.

**Who runs what.** A session may read Azure. It may run one Azure write at a time, when the
owner is there and says go for that step, after it shows the block and names the environment.
The owner alone does:

- the platform apply on production;
- anything that types or changes a password, and the sign-in settings;
- the push to `main`, and the approval of a production deploy;
- on production, a version `force`, a restore and any delete.

A pipeline run never runs `az`, and CI never applies the platform template.

**Where to run it.** In Git Bash, from the repo root, in one shell: the paths are relative, and
later blocks use what the first one sets. Use a worktree of your own, because another session
can move a shared checkout between two blocks:
`git worktree add --detach ../TyrePlatform-release origin/develop`.

Check a tool's flags in its help or its published reference before you write them down here.

## Before anything

```bash
export MSYS_NO_PATHCONV=1   # or Git Bash rewrites /subscriptions/... and the docker mounts
az login --tenant 9688ca2b-20f0-45ba-a560-11b5cfbde338
az account set --subscription 5a61b832-e331-4529-95ed-ae7b07a9697d
az account show --query "{subscription:id, tenant:tenantId}" -o table
ENV=staging   # or prod
RG=rg-tyre-$ENV; PG=psql-tyre-$ENV; KV=kv-tyre-$ENV; KVAPI=kv-tyre-api-$ENV
```

Both environments are in this one subscription. `KV` is the owner's vault and holds the three
passwords. `KVAPI` is the API's and holds the two connection strings, `database-url` and
`job-database-url`. To change environment, run the last two lines again.

Production's server is never stopped, so any state but `Ready` or its Sunday 00:00 UTC
maintenance is an incident. Staging's is left running too. If Azure stops it, the next deploy
starts it.

## Each release

The deploy migrates its environment, then deploys the API and the web (ADR-0028). Once it is
green, run these from a checkout of the commit it deployed. If its Migrate step is red, go to
When a migrate fails.

1. **The database is running, and the firewall admits you.**

   ```bash
   [ "$(az postgres flexible-server show -g $RG -n $PG --query state -o tsv)" = Stopped ] \
     && az postgres flexible-server start -g $RG -n $PG -o none
   ip=$(curl -s https://api.ipify.org)
   az postgres flexible-server firewall-rule show -g $RG -s $PG -n AllowDevMachine --query startIpAddress -o tsv
   echo "your IP: $ip"
   ```

   If the two addresses differ:

   ```bash
   [ -n "$ip" ] && az postgres flexible-server firewall-rule update -g $RG -s $PG -n AllowDevMachine \
     --start-ip-address "$ip" --end-ip-address "$ip"
   ```

2. **Roles, owners and grants**, as `tyreadmin`:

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

   Expect exactly this, with `<n>` the number of ACTIVE tenants. Anything else stops the
   release:

   ```text
   tyreadmin|{tyreadmin=X/tyreadmin}
   f
   f
   f|f|f|f|f|f
   end_trip|app_writer|t|{app_writer=X/app_writer,app_rw=X/app_writer}
   mark_code_on_sidewall|app_writer|t|{app_writer=X/app_writer,app_rw=X/app_writer}
   nominate_for_task|app_writer|t|{app_writer=X/app_writer,app_rw=X/app_writer}
   start_trip|app_writer|t|{app_writer=X/app_writer,app_rw=X/app_writer}
   f|f|f
   f|f|t|f|f|f
   tyreadmin|t|t|{tyreadmin=X/tyreadmin,app_job=X/tyreadmin}
   f
   <n>
   ```

   In the last `tyreadmin` line, the first `t` says that the owner still bypasses row security.
   With an `f` there, the daily job would visit no fleet and every run would still be green
   (ADR-0021, ADR-0025).

3. **Both connection strings.** One that names the admin would run the API outside row-level
   security with every gate green, so each release proves them:

   ```bash
   [ "$KV" = "kv-tyre-$ENV" ] && [ "$KVAPI" = "kv-tyre-api-$ENV" ] && echo "vaults match $ENV" || echo "vaults do not match $ENV"
   az keyvault secret list --vault-name $KV --query "[].name" -o tsv
   echo "--- $KVAPI"
   az keyvault secret list --vault-name $KVAPI --query "[].name" -o tsv
   for s in database-url job-database-url; do
     dsn=$(az keyvault secret show --vault-name $KVAPI -n $s --query value -o tsv)
     docker run --rm -e DSN="$dsn" postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea sh -c \
       'psql "$DSN" -At -F " " -c "SELECT current_user, rolsuper, rolbypassrls, pg_has_role(current_user, '"'tyreadmin'"', '"'MEMBER'"'), pg_has_role(current_user, '"'azure_pg_admin'"', '"'MEMBER'"') FROM pg_roles WHERE rolname = current_user;"'
     case "$dsn" in *pool_max_conns*) echo "$s names pool_max_conns" ;; *) echo "$s names no pool_max_conns" ;; esac
     case "$dsn" in *"@$PG.postgres.database.azure.com"[:/]*) echo "$s names $PG" ;; *) echo "$s does not name $PG" ;; esac
   done
   docker run --rm -e DSN="$dsn" postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea sh -c \
     'psql "$DSN" -At -c "SELECT current_user, count(*) FROM app.active_tenant_ids();"'
   unset dsn
   ```

   Expect, in this order:

   - `vaults match <env>`;
   - `pg-app-job-password`, `pg-app-login-password` and `psql-admin-password` in the owner's
     vault, and `database-url` and `job-database-url` in the API's, each with nothing else;
   - `app_login f f f f`, `names no pool_max_conns` and `names psql-tyre-<env>`;
   - `app_job f f f f` and the same two lines;
   - `app_job|<n>`, the `<n>` of step 2.

   Anything else stops the release. A connection string must not set `pool_max_conns`, because
   it would override the pool that the code sets (ADR-0017).

4. **Record it** in the release table on Confluence page 10682399: date, environment, image,
   schema version, dirty flag and who ran it. The version is on the last line of the deploy's
   Gate step. For production, add the commit, because its image is named by digest:

   ```bash
   az containerapp show -g $RG -n ca-api-$ENV --query "properties.template.containers[0].image" -o tsv
   ```

Never run the test suite (`db/tests/004_tests.sql`) against a deployed environment.

## Promote to production

The deploy itself refuses a commit that is not on `develop`, an image that staging did not pass
and a database that is not at the image's head.

1. **Choose the commit**, one that staging ran green:

   ```bash
   sha=   # the full 40 characters
   git fetch origin
   git merge-base --is-ancestor "$sha" origin/develop && \
     git merge-base --is-ancestor origin/main "$sha" && echo "on develop and ahead of main"
   az acr repository show-tags -n crtyrestaging --repository tyre-api --query "[?@=='$sha-staging-passed']" -o tsv
   az acr repository show-tags -n crtyrestaging --repository tyre-migrate --query "[?@=='$sha-staging-passed']" -o tsv
   ```

   Expect `on develop and ahead of main`, then the tag `<sha>-staging-passed` twice.

2. **See what it carries:**

   ```bash
   git diff --name-only --diff-filter=A origin/main "$sha" -- db/migrations
   git diff --stat origin/main "$sha" -- infra
   echo "SAST hour: $(( (10#$(date -u +%H) + 2) % 24 ))"
   ```

   - **A migration:** approve it only outside 06:00 to 18:00 SAST (NFR-AVL-003). Run first any
     check that its pull request asks for before production. A release without one may go out
     at any time.
   - **A change to the platform template:** apply it from a checkout of `$sha` before the push
     (The platform template). The same goes for a new secret that `infra/app.bicep` names.
   - **An expected interruption:** tell BAC 48 hours ahead.

3. **Fast-forward `main`**, from the owner's own terminal, with the 40 characters typed in place
   of `<sha>`. Never through a pull request (ADR-0004). Git Bash, then PowerShell:

   ```bash
   TYRE_PROMOTE=1 git push origin <sha>:main
   ```

   ```powershell
   $env:TYRE_PROMOTE='1'; git push origin <sha>:main; $env:TYRE_PROMOTE=$null
   ```

4. **Approve the deploy** in the run's "Review deployments" box. The migration runs at the
   approval, not at the push, so check the hour again:

   ```bash
   gh run list -R Rourke9001/TyrePlatform --branch main --commit "$sha" --workflow CI
   ```

5. **Run Each release** with `ENV=prod`.

**What this order rests on.** Every migration leaves the schema usable by the image that is
already running, because the job migrates before the new revision serves. A change that cannot,
such as dropping a column the running code reads, ships in two releases. CI's
`Migration against the serving image` job tests each new migration against the pull request's
base commit and against production's. One corrected in place meets production's only: the base's
database already has its number, so `up` skips it there. A pull request that names its
migrations on a `Two-release change:` line passes that job with a warning.

## Roll back

Going back is a dispatch of **Deploy** from the repo's Actions tab, never a re-run of an old
run, which the deploy refuses:

| | Run it from | `target` | `image_sha`, the full SHA of |
| --- | --- | --- | --- |
| Staging | `develop` | `staging` | a commit that staging deployed |
| Production | `main` | `prod` | a commit that `main` has had and staging passed |

**The oldest commit that works is `0c454834fc59a6cd3b4a77c71d6e10f230beed05`** (#148). An older
image fails on the vehicle drivers and inspection tasks routes, because 000060 changed what they
use. The deploy does not check this:

```bash
git merge-base --is-ancestor 0c454834fc59a6cd3b4a77c71d6e10f230beed05 <sha> && echo "new enough"
```

- It redeploys that commit's image and web under the branch's current template. To undo a
  template change, revert it on `develop`.
- It runs no migration, so the schema stays where it is. To take a schema change back, write a
  new migration. To take data back, restore (`restore-a-database.md`).
- Its gate needs the database at or above the image's head, and clean. An image from before
  `f5c1b9c5` reports no version and passes with a notice.
- An image from before `cf17e522` has no daily job, so the daily job's alert fires each night
  until you go forward again.

Then record it as a rollback in the release table.

If "Re-run failed jobs" cannot find the `web-dist` artifact, use "Re-run all jobs". Both work
only while the commit is its branch's head.

## When a migrate fails

Nothing but the schema has changed: the old revision still serves, and the web was not shipped.
Nothing retries by itself. **Do not force a version until you know what the failed file left.**

1. **Read the log.** The deploy's `::error::` line holds the query. Run it as Read the logs
   shows. Staging's log holds the whole output. Production's holds only the exit code and the
   version, because an error from Postgres can quote a row. `/readyz` gives the version too, as
   does the hand `version` below:

   ```bash
   fqdn=$(az containerapp show -g $RG -n ca-api-$ENV --query properties.configuration.ingress.fqdn -o tsv)
   curl -s --max-time 30 "https://$fqdn/readyz"; echo
   ```

   If the version is dirty, write it down before you force anything: a force clears it.

   If it is clean and nobody has forced it, no file failed. The job could not start, or could not
   take the lock because another execution held it. Re-run the failed jobs once that one has ended.

2. **Find what the failed file left.** A cancelled deploy does not stop the job, so wait until it
   ends, 30 minutes at most. A file runs as one transaction and leaves all of its work or none.
   Where it left nothing, force to the number of the migration before it in `db/migrations`, which
   is not always one lower: `up` cannot start from a number that has no file.
   - **The log shows the file's own SQL error:** it left nothing.
   - **The run was killed, timed out or lost its connection, or the log shows no error, as on
     production:** look in the database for something the file makes or changes. If it is not
     there, the file left nothing. If it is, the file has run: force to its own number, re-run the
     failed jobs, and never replace it.

3. **Put it right.**
   - **On staging**, and only if step 2 found that the file left nothing, run
     `make db-migration-replace N=<the dirty version from step 1>`, correct the file in place, and
     open a pull request. Name the migration first under Decisions, and say how you know that it
     failed and left nothing: no check can see what staging has run. Every migration below that
     number has run and stays as it is. If the file makes a function or view, correct that in
     `db/routines` too, by hand: `make db-migration` would write a new migration, which cannot run
     before this one.
   - **On production**, staging holds the file, so it is never edited, and the cause is data that
     only production has. The migrations before it are applied and stay. Promote nothing more.
     Work out the data repair with a session, test it on a restored copy, get the owner's yes,
     run it, then re-run the failed jobs. To read the error, run the hand `up` against that copy,
     with `PG` set to its name.
   - **If staging's rows stop a migration**, ask first whether production could hold such a row.
     If it could, the migration handles it. If not, clear those rows, or reset staging. Never
     relax the constraint or remove the guard that stopped it.

While the version is dirty, every deploy to that environment stops at Migrate, and a rollback
fails at its gate.

**The hand commands.** Run Each release step 1 first. Run the hand `up` only from a checkout of
the commit on `develop` or `main` whose deploy is migrating, never from a feature branch:

```bash
pw=$(az keyvault secret show --vault-name $KV -n psql-admin-password --query value -o tsv)
echo "pw-length=${#pw}"   # must be non-zero
[ -n "$pw" ] && PGPASSWORD="$pw" docker run --rm -e PGPASSWORD -v "$(pwd)/db/migrations:/migrations" \
  migrate/migrate:v4.20.1@sha256:76cc2074cb6642631f34a898ced71e6aeaa6b1a4d78c4daa743275a22e0c5be7 \
  -path=/migrations -database "postgres://tyreadmin@$PG.postgres.database.azure.com:5432/tyre?sslmode=require" version
unset pw
```

`version` prints the version, with `(dirty)` after a failed file. Put `force <N>` or `up` in its
place for the other two, then read `version` again. `force <N>` writes the number and clears the
flag. It runs nothing.

## The platform template

`infra/platform.bicep` holds the server, the vaults, the storage, the identities, their roles
and the alerts. Apply it before the deploy that needs the change. A deploy that runs too early
fails before the API changes: apply the template, wait ten minutes for the roles, and re-run the
failed jobs.

1. **Read the inputs.** The template sets the admin's password to the one it is given, so it is
   read from the vault each time:

   ```bash
   [ "$(az postgres flexible-server show -g $RG -n $PG --query state -o tsv)" = Stopped ] \
     && az postgres flexible-server start -g $RG -n $PG -o none
   az postgres flexible-server parameter show -g $RG -s $PG -n azure.extensions --query value -o tsv
   pw=$(az keyvault secret show --vault-name $KV -n psql-admin-password --query value -o tsv)
   pwenv=$ENV
   ip=$(curl -s https://api.ipify.org)
   me=$(az ad signed-in-user show --query id -o tsv)
   email=$(az monitor action-group show -g $RG -n ag-tyre-owner --query "emailReceivers[0].emailAddress" -o tsv)
   ```

   Expect `PGCRYPTO` and `BTREE_GIST`. If another extension is listed, add it to the template
   first, or the apply removes it.

2. **What-if.** Read every line before you apply:

   ```bash
   platform() {
     [ -n "$pw" ] && [ -n "$ip" ] && [ -n "$me" ] && [ -n "$email" ] || { echo "an input is empty"; return 1; }
     [ "$pwenv" = "$ENV" ] || { echo "the password was read for '$pwenv', not $ENV: run step 1 again"; return 1; }
     PG_ADMIN_PASSWORD="$pw" DEPLOYER_OBJECT_ID="$me" DEV_MACHINE_IP="$ip" OWNER_ALERT_EMAIL="$email" \
       az deployment group "$@" -g $RG -p infra/platform.$ENV.bicepparam
   }
   echo "ENV=$ENV ip=$ip me=$me pw-length=${#pw} email-length=${#email}"
   platform what-if
   ```

   These Modifies showed on every run up to 14 Dec 2026, and change nothing:

   | Resource | Properties |
   | --- | --- |
   | `cae-tyre-<env>` | `customerId`, `peerAuthentication`, `peerTrafficConfiguration` |
   | role assignments | `principalId` to a `reference(...)`, `principalType` |
   | `psql-tyre-<env>` | read-only ones: `dataEncryption`, `network`, `replica`, `replicationRole`, `storage` `iops`, `tier` and `type` |
   | `blobServices/default` | `allowPermanentDelete` |
   | the `photos` container | its encryption scope |
   | `stapp-tyre-<env>` | its repository properties |

   Anything else is a real change. Go on only if it is the one you came to make. A Delete or a
   Create of a role assignment that you did not write means its name has drifted: fix the
   template.

3. **Apply:**

   ```bash
   platform create -n platform-$(date +%Y%m%d%H%M) -o none
   unset pw pwenv email
   ```

   On `RoleDefinitionDoesNotExist`, a new role has not reached every region yet: wait five
   minutes and apply again.

4. **List what each identity holds:**

   ```bash
   for id in api deploy migrate; do
     pid=$(az identity show -g $RG -n id-tyre-$id-$ENV --query principalId -o tsv)
     echo "id-tyre-$id-$ENV=$pid"   # must be non-empty
     [ -n "$pid" ] && az role assignment list --assignee-object-id "$pid" --all --include-groups \
       --query "[].{role:roleDefinitionName, scope:scope}" -o table
   done
   ```

   Expect these rows and no others:

   | Identity | Roles |
   | --- | --- |
   | `api` | `AcrPull` on `crtyrestaging`; `Key Vault Secrets User` on `kv-tyre-api-<env>`; `Storage Blob Data Contributor` on the `photos` container |
   | `deploy` | `TyrePlatform deploy <env>` on `rg-tyre-<env>`; on `crtyrestaging`, `AcrPush` for staging or `AcrPull` for production |
   | `migrate` | `AcrPull` on `crtyrestaging`; `Key Vault Secrets User` on `kv-tyre-<env>` |

   Any other row stops the release. The admin password in `kv-tyre-<env>` opens every fleet's
   rows, so only the owner and the migration job may read that vault.

**When a deploy fails on the API identity's roles.** Every deploy runs `scripts/deploy-roles.sh`
before it changes anything. Its `::error::` line names a rule:

- **Rule 1 or 2:** remove the grant it names, then re-run the failed jobs.
- **Rule 3:** the owner's vault is not in RBAC mode. A platform apply restores it.
- **Rule 4 or 5:** the check could not read what it needs. There is no grant to remove. Post the
  log on the ticket of the work in hand, and do not weaken the check.

**When a deploy lacks a permission** (`AuthorizationFailed`, or a refused push), never give the
deploy identity Contributor: it can reset the database admin's password. For a refused push, look
for the missing registry role in step 4's list. Otherwise add the one action the error names to
`deployRole` in `infra/platform.bicep` by pull request, apply it, wait ten minutes and re-run the
failed jobs.

## Read the logs

Lines reach the workspace a few minutes after they are written.

```bash
wsid=$(az monitor log-analytics workspace show -g $RG -n log-tyre-$ENV --query customerId -o tsv)
echo "wsid=$wsid"   # must be non-empty
logs() { az monitor log-analytics query -w "$wsid" -o table --analytics-query "$1"; }
```

**A failed migrate:** `logs "<the query from the ::error:: line>"`.

**The API's errors:**

```bash
logs "ContainerAppConsoleLogs_CL | where TimeGenerated > ago(2h) | where ContainerAppName_s == 'ca-api-$ENV' | extend entry = parse_json(Log_s) | where tostring(entry.level) == 'ERROR' | project TimeGenerated, msg = tostring(entry.msg), request_id = tostring(entry.request_id), route = tostring(entry.route), status = entry.status, sqlstate = tostring(entry.sqlstate), constraint = tostring(entry.constraint), error_type = tostring(entry.error_type), panic_type = tostring(entry.panic_type), panic = tostring(entry.panic) | order by TimeGenerated asc"
```

**One request**, by its `X-Request-Id` header or the `request_id` of an error:

```bash
rid=<the request id>
logs "ContainerAppConsoleLogs_CL | where TimeGenerated > ago(2h) | where ContainerAppName_s == 'ca-api-$ENV' | extend entry = parse_json(Log_s) | where tostring(entry.request_id) == '$rid' | project TimeGenerated, level = tostring(entry.level), msg = tostring(entry.msg), route = tostring(entry.route), status = entry.status | order by TimeGenerated asc"
```

`alert-tyre-api-errors-<env>` emails the owner within minutes of any `ERROR` line from the API.
Besides a 500, a failed startup, a wrong identity provider setting, a failed exception pass and a
failed refresh of the sign-in keys write one. A client that left (499) and a photograph store that
did not answer (503) do not. `docs/architecture.md`, Observability, says what each line may hold.

**The daily job**, which runs at 22:15 UTC, 00:15 in South Africa:

```bash
logs "ContainerAppConsoleLogs_CL | where TimeGenerated > ago(12h) | extend entry = parse_json(Log_s) | where tostring(entry.job) == 'daily' | project TimeGenerated, event = tostring(entry.event), tenants = entry.tenants, created = entry.created, failed_tenants = entry.failed_tenants, tenant_id = tostring(entry.tenant_id), step = entry.step, sqlstate = entry.sqlstate, error_type = entry.error_type | order by TimeGenerated asc"
```

`alert-tyre-daily-job-<env>` emails the owner when no run has written `daily_job_succeeded` for 26
hours. To run the job by hand, and see how each run ended:

```bash
az containerapp job start -g $RG -n caj-daily-$ENV -o none
az containerapp job execution list -g $RG -n caj-daily-$ENV \
  --query "[].{name:name, status:properties.status, start:properties.startTime}" -o table
```

**The photograph store.** The API probes it once at startup:

```bash
logs "ContainerAppConsoleLogs_CL | where TimeGenerated > ago(30m) | extend entry = parse_json(Log_s) | where tostring(entry.msg) == 'photo store probe' | project TimeGenerated, result = tostring(entry.result), status = entry.status, code = tostring(entry.code) | order by TimeGenerated desc"
```

- `answered` with 404 means that the address, the identity and the role all work.
- `refused` with 403 means that the role is missing, or is only minutes old.
- `refused` with 404 means that the address names no container.
- `unreachable` is a network or settings fault.

After a fix, restart the API so that it probes again:

```bash
rev=$(az containerapp show -g $RG -n ca-api-$ENV --query properties.latestRevisionName -o tsv)
[ -n "$rev" ] && az containerapp revision restart -g $RG -n ca-api-$ENV --revision "$rev" -o none
```
