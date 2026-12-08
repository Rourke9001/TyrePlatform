# Design: every deploy migrates its database first (TYRE-434)

- **Date:** 2026-12-08
- **Ticket:** TYRE-434, rewritten on 8 Dec 2026 to carry owner ruling U280.
  It leads Pilot build 2 as row 37 of `docs/implementation-order.md`.
- **Decisions it rests on:**
  - Owner ruling U280 (TYRE-434 comment 14524). Every deploy runs its
    migrations first and then deploys, on staging and production, from the
    same pipeline. It supersedes U94.
  - ADR-0017 and its amendments: two environments, build once, the owner
    applies the platform template and the pipeline applies the app template
    (U117), production runs an image by the digest staging passed (U140),
    two vaults per environment (U142), the deploy identity's custom role
    (U241).
  - ADR-0025, which already runs a Container Apps job in each environment.
  - CLAUDE.md rule 1. `tyreadmin` bypasses row-level security, so who can
    reach its password is a tenant isolation question.
- **SRS:** the ticket cites no requirement. The design keeps NFR-AVL-003
  (production's release window) and NFR-MNT-006 (rollback by redeploying an
  image) as ADR-0017 reads them. No SRS row changes.
- **Product questions:** none. U280 settled the one product decision. Every
  open question was an engineering one, and section 11 lists each call with
  its source.

## 1. Why this exists

A merge to `develop` deploys staging, and the migrate is a hand step that
keeps being missed. 000067 waited eleven days, 000069 a day, 000072 and
000073 until someone asked. In that gap staging runs new code on an old
schema, and requests that need the new schema fail while the gate stays
green, because `/readyz` only pings. Production has the same gap in a worse
form. Its order, migrate and then promote, is a runbook procedure that
nothing checks (TYRE-433).

U280 closes the gap by making the migrate a step of the deploy. This spec
says how.

## 2. What changes for the owner

- A merge that carries a migration leaves staging at that migration with no
  hand step. A promotion of `main` does the same for production, after the
  owner's approval in "Review deployments".
- If a migrate fails, the deploy stops red before the API or the web
  changes. The owner reads the job's log in Log Analytics and decides.
  Nothing forces a version.
- `/readyz` shows the schema version, so the release record reads it from a
  URL and nobody runs `migrate version` for it.
- One platform apply per environment comes before the first deploy that
  carries this change (section 6).

## 3. Goals, non-goals, anti-goals

**Goals**

1. A deploy migrates to the commit's head before any revision changes, on
   both environments, in one workflow.
2. A failed or dirty migrate stops the deploy before the API template is
   applied.
3. The deploy refuses a release whose database version and image head
   differ after the job.
4. The admin password never reaches the GitHub runner, the Actions log, the
   API's identity or the API's vault.
5. Production runs only migration files that staging ran, by digest, as it
   already does for the API image.

**Non-goals**

- Running the suite against a deployed environment (TYRE-374, U92).
- Automating the runbook's role and grant queries (Each release, step 4).
  They stay hand checks, run after the job.
- Down migrations. A rollback still runs none.
- A database role narrower than `tyreadmin` for migrations. TYRE-437's
  follow-up owns that.
- A role check on the new migrate identity in `scripts/deploy-roles.sh`.
  That script judges the API identity, and widening it is its own piece of
  work.

**Anti-goals**

- The API never migrates at startup and never holds an admin credential.
- No step prints the job's console log into the Actions log. The repo is
  public, and a failed statement's error can quote a row (NFR-PRV-007).
- Production's job writes none of `migrate`'s own output to Log Analytics
  either, for the same reason (section 5.2).
- No automatic `force`, retry of a failed migrate, or down migration.
- Migrations are never applied before the merge. A migration is editable on
  its branch (`.claude/hooks/migration-immutable.sh`), so only a commit on
  `develop` reaches an environment.

## 4. Approaches

**A. A Container Apps job that runs a migrate image built for the commit.**
The deploy builds `tyre-migrate:<sha>`, which is the pinned `migrate/migrate`
image with that commit's `db/migrations` copied in. A manual job,
`caj-migrate-<env>`, runs it as its own identity. This is the ticket's
direction and the one chosen. Its cost is a second image to build, record
and pin.

**B. One image.** Copy the `migrate` binary and the migrations into the API
image and run the job from it, as the daily job does (ADR-0025). The
existing digest pin and staging record would then cover the migrations for
free. Rejected because the binary is 61 MB (measured in the pinned image),
which would more than triple an image that staging pulls on every cold
start, and because the API's runtime image would carry a schema owner's
tool it must never run.

**C. The API migrates when it starts.** Rejected. The API connects as
`app_login` and must never hold the admin's credential (rule 1), and two
replicas would race.

**D. The GitHub runner runs `migrate` itself.** Rejected. The runner would
need the admin password and a firewall rule for GitHub's address ranges,
and TYRE-438 exists to keep that password out of the pipeline's hands.

**E. Keep the hand step and add only the guard** (the ticket's original
scope under U94). Superseded by U280.

## 5. The design

### 5.1 The migrate image

A new Dockerfile, `FROM` the `migrate/migrate` image at the tag and digest
`docker-compose.yml` and `ci.yml` already pin, plus one `COPY` of
`db/migrations` to `/migrations`, and one small entry script with a test
(section 5.2, What the job logs). Renovate must bump the new pin together
with the other two, so the three never differ.

Staging's deploy builds and pushes `crtyrestaging.azurecr.io/tyre-migrate:<sha>`
beside `tyre-api:<sha>`, under the same rule: a tag is pushed once, and a
re-run reuses the pushed image. Production builds nothing.

### 5.2 The job

`caj-migrate-<env>` is declared in a new template, `infra/migrate.bicep`,
that the pipeline applies. It cannot live in `infra/app.bicep` as the ticket
sketched, because that template also holds the API, and the job must exist
with the new image before the API's revision changes. Section 11, call 2.

- Manual trigger, one replica, `replicaRetryLimit: 0`, `replicaTimeout: 1800`.
  A retry over a failed migration can only fail again on the dirty flag, so
  the deploy's re-run is the retry.
- Identity `id-tyre-migrate-<env>`, used for the registry pull and the
  secret. It is neither the API's identity nor the deploy's.
- One secret, a Key Vault reference to `psql-admin-password` in
  `kv-tyre-<env>`, bound to the container as `PGPASSWORD`.
- Arguments: `-path=/migrations`, `-database` with a URL that carries no
  password, `postgres://tyreadmin@<server>:5432/tyre?sslmode=require`, and
  `up`. The pinned CLI takes the password from `PGPASSWORD` (section 11,
  call 3), so no second copy of the admin password exists, no DSN secret
  needs rotating, and the URL in the template and in any log holds no
  secret.

`migrate up` exits non-zero on a failed file, on a database already marked
dirty and on a lock it cannot take. It takes a Postgres advisory lock, so
two runs never apply the same file. Exit 0 therefore means the database is
at this image's head and clean.

**What the job logs.** When a statement fails, `migrate` prints the
Postgres error with its detail and the statement. Probed on a scratch
database with the pinned image, a duplicate key printed
`Key (email)=(jane.probe@example.test) already exists`. A job's console
lines go to Log Analytics, and the repo already holds a job's lines to
NFR-PRV-007: a failure line never carries the error's text
(`api/CLAUDE.md`, The job subcommand). So the image's entry script runs
`migrate up` in one of two ways, chosen by the environment's template:

- **Staging logs in full.** Staging holds no real data (ADR-0017, U116),
  and it is where a broken migration file is found, so the error is worth
  having in the log.
- **Production is quiet.** The script discards `migrate`'s output and
  writes two lines of its own: the exit code, and what `migrate version`
  prints, which is the version and whether it is dirty. To see the error,
  the owner runs the hand command from the runbook's recovery section, and
  the text goes to their terminal only, as it did before this change.

The script exits with `migrate up`'s exit code in both ways.

### 5.3 What the owner's platform template gains

`infra/platform.bicep`, applied by the owner (U117):

- the identity `id-tyre-migrate-<env>`;
- AcrPull for it on `crtyrestaging`, through the `acr-pull.bicep` module;
- Key Vault Secrets User for it on `kv-tyre-<env>`, at vault scope. The
  vault's other secrets, `pg-app-login-password` and
  `pg-app-job-password`, are lesser credentials than the one the job
  exists to use;
- one new action on the deploy identity's custom role,
  `Microsoft.App/jobs/start/action`. The role already holds
  `Microsoft.App/jobs/write`, the managed environment join and the identity
  assign action for the daily job, and `*/read` covers reading an execution.

The API identity gains nothing. `scripts/deploy-roles.sh` keeps refusing a
deploy in which it reaches `kv-tyre-<env>`. The comments in
`platform.bicep` that say who reads each vault are updated to name the new
reader.

### 5.4 What this gives the deploy identity, said plainly

Microsoft's jobs page says: "Permission to start a job can provide access
to that job's secrets." A start can replace the job's template for that one
execution, and the role can write the job. So anything that holds the
deploy identity's token can run a container of its choosing with the admin
password. TYRE-438 took that reach away, and U280 gives a narrower form of
it back, because a pipeline that migrates is a pipeline that runs SQL as
the schema owner. No design that keeps U280 avoids it.

What still holds:

- No long-lived secret exists. The token comes from OIDC, only in the two
  deploy jobs, and only from `develop` or `main`.
- npm and its dependency code run in a job with no token (TYRE-437).
- Production's deploy waits for the owner's approval (U201).
- The role still cannot reset the admin password, list storage keys or
  write a role assignment.

The new ADR records this under Consequences, and the owner accepts it with
this spec.

### 5.5 The deploy's order

In `deploy.yml`'s `api` job, for a normal deploy:

1. Guard, sign-in, the API identity's roles, database running. Unchanged.
2. Build and push both images (staging only).
3. Staging: both images exist. Production: `scripts/deploy-guard.sh image`
   admits each image only with its staging record and pins each by digest.
   The `image` mode gains the repository name, so one rule covers
   `tyre-api` and `tyre-migrate`.
4. Apply `infra/migrate.bicep` with the migrate image.
5. Migrate: a new script, `scripts/deploy-migrate.sh`, starts the job,
   waits for the execution and judges it.
6. Apply the app template. Unchanged.
7. Gate, with the schema check of section 5.7.

The script in step 5:

- starts `caj-migrate-<env>` and reads the execution's name from the answer.
  No name is a refusal;
- polls that execution's `properties.status` until it is terminal.
  `Succeeded` passes. `Failed`, `Stopped`, `Degraded` or any status the
  script does not know fails at once. Still running at the bound,
  `replicaTimeout` plus five minutes, fails;
- on any failure, prints one `::error::` line with the execution's name and
  status, and where the owner reads the log: the Log Analytics query for
  that execution and the runbook section. It never fetches the log;
- treats an `az` call that fails while polling as no answer and reads
  again, up to the bound. A failed start is a refusal.

A failure in step 4 or 5 ends the job before step 6, so no revision
changes, and the `web` job, which needs `api`, does not run. A check in
`make lint` holds that order in `deploy.yml`: the migrate step comes before
"Apply the app template" and carries no `continue-on-error`.

The `api` job's `timeout-minutes` rises from 45 to 80 to hold the job's
bound. The staging record step in the `web` job writes
`tyre-migrate:<sha>-staging-passed` beside the API's record, with the same
conditions.

**A rollback dispatch** skips steps 4 and 5. A rollback runs no down
migration, so the schema stays where it is, as the runbook already says.

### 5.6 `/readyz` reports the schema

Three new fields beside `status`, `sha` and `revision`:

- `schemaVersion`: the version in `public.schema_migrations`, a number;
- `schemaDirty`: that row's dirty flag;
- `schemaHead`: the highest migration number in the commit the image was
  built from, set at link time as `sha` is. The deploy passes it as a build
  argument, read from `db/migrations` by one small script that has a test.

Rules:

- `status` and the HTTP code keep their meaning. They follow the ping
  alone. An old revision on a newer schema must stay ready, or the minutes
  between the job and the new revision would be an outage.
- The read rides the ping's flight, so `/readyz` still costs the database
  one flight per `readyFor` (TYRE-405), and it fits inside `readyTimeout`.
- If the read fails or finds no row, or the image has no head, the field is
  `null`. The error text never reaches the body.
- The route is public and already shows the commit. A schema number adds
  nothing an attacker can use.

The API connects as `app_login`, which cannot read
`public.schema_migrations` today (checked on the local database: the table
has no grant). Migration 000074 grants `app_login` `SELECT` on it and
nothing else, and its down revokes it. `db/tests/` gets a section that
pins the grant: `app_login` reads one row and holds no other privilege on
the table. The table holds one row with no tenant data, so row-level
security is not in play, but the grant is a grant, and the rls-auditor
reviews it.

### 5.7 The gate

`scripts/deploy-gate.sh` keeps its four conditions and adds the schema. It
judges the schema only on an answer from the new revision, one with code
200, the expected commit and this deploy's revision name. Until the new
revision is ready the old one answers through the same address, and after
a migration it truthfully reports a database ahead of its own head. That
answer is never a verdict.

- **Normal deploy.** The new revision's `/readyz` must show `schemaVersion`
  equal to `schemaHead` and `schemaDirty` false. A `null` in any of the
  three fails. A mismatch that outlasts one `readyFor` window fails at once
  with both numbers in the error, since waiting cannot fix it.
- **Rollback dispatch.** `schemaVersion` must be at or above `schemaHead`
  and not dirty. An image from before this change has no fields. That
  passes with a `::notice::`, because the runbook's rollback floor is the
  owner's to hold.

The job's exit status is the check that stops a deploy before anything
changes. The gate is the second, independent reading, taken from the
running image, and it is what the ticket means by the deploy checking that
the two match after the job. A red gate leaves the new revision live, as a
red gate does today, but the `web` job does not run and staging writes no
record, so production can never take that commit.

### 5.8 What the running image must tolerate

Between the job and the new revision, the old image serves on the new
schema. That was already production's rule: every migration leaves the
schema usable by the image that is running, and one that cannot ships in
two releases. It now holds on staging too. The pull request template's
question stays as it is.

The job migrates to head in one run. A migration that needs a hand check
before the next one runs ships in a release of its own.

### 5.9 When a migrate fails

A failed file leaves the version dirty, and every later deploy to that
environment stops at the migrate step until someone clears it. On staging
that means every merge's deploy is red until the fix lands. That is the
intended stop, and the runbook says so. The fix depends on where the file
failed.

- **On staging, a file no environment has applied.** A revert pull request
  removes the pair from `develop`. The owner reads the job's log, confirms
  the failed file left nothing behind, and forces the version back to the
  one before it with the hand command. The revert's own deploy then
  migrates nothing and goes green. The corrected migration comes back as a
  new pull request. Removing the pair does not break the rule in
  `db/CLAUDE.md`, which protects a migration that has run somewhere. This
  one ran nowhere, and the hook blocks an edit, not a revert (section 11,
  call 13).
- **On production, a file staging applied.** The file stays, because
  staging holds it. The cause is data only production has. The owner
  decides between repairing that data and running the deploy again, and
  taking the release back. Either way the owner clears the dirty flag by
  hand, and the runbook does not choose for them.

No hook changes in this branch.

## 6. Order, and the steps around the merge

**Before the merge, on staging.** The owner applies `infra/platform.bicep`
(runbook, bring-up step 4's command). Without it, the first deploy after
the merge fails at step 4 or 5, before anything changes, and staging stays
on the old image until the apply is done and the deploy re-run.

**The merge's own deploy** is the first live run. It applies 000074 through
the job. That run settles what only Azure can show:

- the database firewall admits the job. The daily job already reaches the
  server from the same Container Apps environment through the
  `AllowAzureServices` rule, so this is expected to hold;
- the Key Vault reference resolves for the new identity;
- `az containerapp job start` returns the execution's name, and the status
  values are the ones the script knows.

**Production catches up first, the old way.** Production is at schema 58
and owes three one-time records at its next promotion: the daily job, the
photographs' storage role and the narrowing of the deploy identity, plus
PR #268's two queries before 000071. Each record is written around a hand
migrate that runs before the push, and two of them cannot be reordered.
`app_job`'s password can only be set once 000063 has created the role, and
the photographs' role must be applied after its deploy. So production's
first promotion after this merge is of a `develop` commit from before it,
run by the runbook as that commit has it, hand migrate included. The
first promotion that carries this change then starts from a production at
000073 with those records done, and needs only the platform apply for the
migrate identity before the push. That apply adds no role to the API
identity, so `main`'s older `deploy-roles.sh` does not refuse it. The owner
confirms this route with the spec. The other route, one job run from 58 to
74 with the three records rewritten around it, is not designed here.

**The release window moves to the approval.** The migrate now runs when the
owner approves the `deploy-prod` jobs, not when they push. When a promotion
carries a migration, the owner approves only outside 06:00 to 18:00 SAST
(NFR-AVL-003). The check before the push stays as an early warning, and so
does running any pre-check a pending migration's pull request names. The
runbook and ADR-0017's amendment both say this.

**After the merge.** The Confluence environment page (10682399) gains rows
for the new identity and job, through the owner's Cowork agent. Close-out
lists it.

## 7. Documentation

- **ADR-0028**, new: the job, its identity and secret, the deploy order,
  the failure stop, section 4's options and section 5.4's consequence.
- **ADR-0017**: a dated amendment. Its "Release order" bullet no longer
  holds, and it points at ADR-0028.
- **`docs/runbooks/environment-release.md`**:
  - a one-time section, "The migration job (TYRE-434)", with the platform
    apply, a listing of the new identity's two role assignments, and what
    the first deploy proves;
  - Each release loses "When to migrate" and its hand migrate. Its version
    check reads `/readyz`. Step 4's checks and step 5's record stay, run
    after the deploy;
  - Promote to production: step 2 becomes the window check and the pending
    pre-checks before the push, the deploy migrates, and step 4's checks
    run after it;
  - a section for a failed migrate, which says where the log is, that
    production's log holds only the exit code and the version, how the
    owner sees the error by hand, and section 5.9's two cases. The hand `migrate` commands move there as the
    recovery tool, with the pinned image's current tag and digest;
  - Promote to production says its first run after this merge promotes a
    commit from before it (section 6), and that a later promotion needs
    production at 000073 or above with the three records done;
  - while an environment's image predates this change, its `/readyz` has
    no schema fields. Each release, Promote to production and close-out's
    step 7 then read the version with the recovery section's hand
    `version` command, or from the release table's last row. Close-out
    keeps its read-only server and firewall reads for that case. From red
    team round 2;
  - the three one-time records (The daily job, Photographs' storage role,
    Narrowing the deploy identity) keep their steps. Where one cites Each
    release's hand migrate, it cites the recovery section's commands;
  - Roll back says the dispatch runs no job.
- **Every other line that describes the hand migrate** is corrected in this
  branch, since the branch makes it false: `.claude/commands/close-out.md`
  (its "migrate owed" listing and step 7), `.claude/commands/pipeline.md`
  (Hand-over step 5's "staging's migrate"), and any other the builder finds
  with a search for `Each release`, `U94` and `migrate`.
- Comments in `deploy.yml`, `infra/app.bicep` and `infra/platform.bicep`
  that describe the deploy's steps or the role's actions.

## 8. Testing

- `db/tests/`: the 000074 grant, as section 5.6 says.
- Go, `/readyz`: at head and clean; behind; dirty; the read fails and the
  fields are `null` while `status` stays `ready`; the ping fails and
  `status` is `unready`; one flight per `readyFor` still.
- `scripts/deploy-migrate.sh`, with a stub `az` that records every call:
  `Succeeded`; `Failed`; an unknown status; never terminal, with a short
  bound; a start that returns no name; an `az` failure while polling. Each
  failing case exits non-zero having made no call that writes a container
  app or a deployment. A new make target runs it, and `make test` includes
  it.
- The image's entry script, against the local database or a stub
  `migrate`: full mode passes the output through; quiet mode prints only
  its two lines when a statement fails with a row value in the error; both
  exit with `migrate up`'s code.
- `scripts/deploy-gate.test.sh`: equal passes; behind, dirty and `null`
  fail; rollback mode with the database ahead passes, with no fields passes
  with a notice, and dirty fails; an old revision that reports the database
  ahead of its head, followed by the new revision at head, passes; an old
  revision's answer alone never fails the gate before the timeout.
- `scripts/deploy-guard.test.sh`: the `image` mode for `tyre-migrate`, with
  and without its record.
- `make deploy-roles-test`: a case that pins the deploy role's action list
  in `infra/platform.bicep` to the current list plus
  `Microsoft.App/jobs/start/action`, so any other gain fails.
- The migration head script: a case for the highest number and for an empty
  directory.
- Bicep lint covers `infra/migrate.bicep`, and actionlint and
  `scripts/check-workflow-token-jobs.mjs` cover `deploy.yml`.

## 9. The ticket's definition of done

| Item                                                        | Where                                                        |
| ----------------------------------------------------------- | ------------------------------------------------------------ |
| An ADR, and ADR-0017 amended                                | Section 7                                                    |
| Staging reaches a migration with no hand step               | Shown by the merge's own deploy, which carries 000074        |
| A failed or dirty migrate stops before any revision changes | Sections 5.2 and 5.5, `scripts/deploy-migrate.sh`'s test     |
| The deploy refuses a version and head that differ           | Sections 5.6 and 5.7, the gate's and `/readyz`'s tests       |
| The deploy role gains only the job's update, start and read | Section 5.3. Update and read are already held; start is new  |
| The runbook drops the hand migrate                          | Section 7                                                    |
| `make check` green, rls-auditor on grants and roles         | The run's gate and review loop                               |

## 10. Left to the builder

- File and flag names not given above, the new make target's name, and the
  test section numbers.
- How the scripts parse JSON, in keeping with the scripts beside them.
- The Go shape of the version read, as long as section 5.6's rules hold and
  the query runs on the probe's flight, never per request.
- Whether `infra/migrate.bicep` takes its values from a param file per
  environment, as `app.bicep` does, or from inline parameters.
- The exact Log Analytics query in the failure message.
- How the lint check of the step order is written.

## 11. Lead's calls

1. **A separate migrate image, not one image.** The `migrate` binary in the
   pinned image is 61,092,002 bytes (`ls -l /usr/local/bin/migrate` in
   `migrate/migrate:v4.20.1`), and staging's API scales to zero.
2. **The job has its own template.** One ARM deployment cannot create a job
   and wait for a run of it before it updates another resource, and
   `infra/app.bicep` updates the API (`infra/app.bicep:69`).
3. **The password arrives as `PGPASSWORD`, with no DSN secret.** Checked on
   the local database with the pinned image: `version` with a URL that has
   no password failed with `pq: password authentication failed`, and with
   `PGPASSWORD` set it printed `73` and exited 0. The `pq:` prefix shows
   the driver is `lib/pq`.
4. **Secrets User at vault scope on `kv-tyre-<env>`**, not on the one
   secret. "Assigning roles on individual keys, secrets and certificates is
   not recommended"
   (learn.microsoft.com/azure/key-vault/general/rbac-guide).
5. **No retry, a 30 minute replica timeout.** "To fail a replica without
   retrying, set the value to `0`"
   (learn.microsoft.com/azure/container-apps/jobs). A dirty database
   refuses every later run with "Dirty database version"
   (github.com/golang-migrate/migrate/blob/master/GETTING_STARTED.md), so a
   retry adds nothing.
6. **Concurrent runs are safe.** "the Postgres driver uses the
   `pg_advisory_lock` function"
   (github.com/golang-migrate/migrate/blob/master/FAQ.md), and the deploy
   jobs already share one concurrency group per environment
   (`.github/workflows/deploy.yml:75`).
7. **The role gains `Microsoft.App/jobs/start/action` and nothing else.**
   The jobs page lists it with `Microsoft.App/jobs/executions/read`, which
   `*/read` covers (`infra/platform.bicep:279`).
8. **The execution's status is `properties.status`.** Read from staging's
   daily job on 8 Dec 2026: `caj-daily-staging-29944695`, `Succeeded`.
9. **The firewall needs no change.** `AllowAzureServices` is the 0.0.0.0
   rule (`infra/platform.bicep:356`), which is "Allow public access from
   any Azure service within Azure to this server"
   (learn.microsoft.com/azure/postgresql/flexible-server/concepts-firewall-rules),
   and the daily job already connects from the same environment.
10. **`/readyz` reads the version through a grant, not a definer
    function.** The table holds no tenant data, and one `SELECT` grant is
    the smallest change that lets `app_login` read it.
11. **The job's log stays out of the Actions log.** The repo is public and
    a failed statement can quote a row (NFR-PRV-007,
    `api/CLAUDE.md`, The job subcommand).
12. **The release window stays a hand check, made at the approval.** The
    ticket does not ask the deploy to enforce NFR-AVL-003. The migrate
    runs when the owner approves the production jobs
    (`.github/workflows/deploy.yml:65`, U201), so that is when the window
    binds. From red team round 1, finding I1.
13. **A migration that failed on staging is reverted, then the owner forces
    the version back.** golang-migrate's own procedure for a dirty version
    is to fix the cause and "force your database version" to its real
    state (github.com/golang-migrate/migrate/blob/master/GETTING_STARTED.md).
    The hook judges an Edit or Write of a file that exists on
    `origin/develop` (`.claude/hooks/migration-immutable.sh:9` and `:22`),
    so a revert passes it. From the builder check.
14. **Production's catch-up is not rewritten around the job.** Its three
    one-time records have orders a single job run cannot keep
    (`docs/runbooks/environment-release.md`, The daily job and
    Photographs' storage role). From the builder check, and the owner
    confirms the route with the spec.
15. **Production's job is quiet, staging's logs in full.** Lead's ruling
    on red team round 1, finding I2, made after the owner approved the
    spec. It changes section 5.1's first draft, which had no script in the
    image. `migrate`'s failure text quotes row values (probe of 8 Dec 2026
    in section 5.2), and a job's console line never carries the error's
    text (`api/CLAUDE.md`, The job subcommand, NFR-PRV-007). Staging holds
    no real data (ADR-0017). The ruling keeps the requirement as it
    stands, so no SRS row changes.
16. **The gate reads the schema from the new revision only.** In single
    revision mode the old revision answers until the new one is ready
    (`infra/app.bicep:81`, `docs/lessons.md` 2026-10-11). From red team
    round 1, finding C1.
