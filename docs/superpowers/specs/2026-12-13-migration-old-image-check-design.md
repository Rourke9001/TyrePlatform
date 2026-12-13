# A migration is checked against the image that will serve on it

TYRE-508. Owner ruling U299 (12 Dec 2026) puts it before build 3. ADR-0028,
`docs/runbooks/environment-release.md` (Promote to production, What this
order rests on). No SRS ID is cited by the ticket, and none is changed.

## Intent

Every deploy migrates first, and the image already running then serves on
the new schema until the new revision is ready (ADR-0028). A rollback runs
no down migration, so an old image must also live on a newer schema. The
rule that each migration keeps the running image working is written in the
runbook and asked by the PR template's Migration box, and nothing runs it.
It broke once already (000060). From BAC's live onboarding, every release
leans on it.

This change makes CI run the rule: on every pull request that adds a
migration, the image that will be serving when that migration lands is run
against a database migrated to the PR, and a break fails the PR.

## Goals

- G1. A CI job runs on a pull request that adds a file under
  `db/migrations/`, and shows as skipped on every other pull request and on
  every push.
- G2. The job migrates a database the way an environment is migrated: from
  the old image's schema, holding data, up to the PR.
- G3. It runs the old image's release build against that database and
  requires a clean, ready answer.
- G4. It runs the old commit's own API integration tests against that
  database: the old code's reads and writes, through its own SQL, on the
  new schema.
- G5. A failure of G3 or G4 fails the PR, unless the PR body names the
  added migrations as a two-release change.
- G6. A probe migration that drops a column the old image reads makes the
  job fail, and this PR records the run.
- G7. `db/CLAUDE.md`, the PR template and the runbook name the check.

## Non-goals

- Proving a migration correct. The suite (`make db-test`) does that.
- Proving the down file. A rollback runs no down migration (ADR-0028).
- Checking an old image's web bundle. The web holds no SQL; the deploy
  ships the web after the API, and the old web talks to whichever API
  serves.
- A static migration linter (squawk, strong_migrations style rules). The
  ticket asks for the old image to run, and a linter cannot tell which
  column the old code reads.
- Branch protection. Ruleset 21929055 requires no status check today, so
  the owner already merges on CI's colour; this changes no ruleset.

## Anti-goals

- The PR job never holds an Azure credential, never pulls from
  `crtyrestaging`, and never reaches a deployed database (TYRE-438,
  ADR-0028: tokens exist only in the two deploy jobs, from `develop` or
  `main`).
- No PR-supplied text is interpolated into a `run:` script (GitHub's
  script-injection guidance).
- A check that cannot run fails red. It never passes by skipping
  (CLAUDE.md, Formatting and linting are not advisory).

## The design

### D1. When it runs

A small job, `changes`, on `pull_request` only, lists the files the PR adds
under `db/migrations/` against the base branch:
`git diff --name-only --diff-filter=A <base sha>...<head sha> -- db/migrations`,
the shas from the event payload. It outputs the added file names and
whether there are any. The check job `needs: changes` and runs only when
there are; otherwise GitHub shows it as skipped (G1). On push events
neither job runs.

### D2. Which image is "old"

The old image is the image that will be serving when this PR's migrations
run on an environment. There are two such images, and the job checks each
distinct one (owner ruling U313, 13 Dec 2026, which replaces the ticket's
"the image staging last passed"):

- **Staging's next:** the PR's base commit, `pull_request.base.sha`. When
  the PR merges, staging's deploy migrates while the image of the commit it
  merged onto still serves, and that is the base (or a commit the PR is
  rebased onto before the merge, which the push's new run picks up). It needs no
  lookup, and it is right while a develop deploy is still in flight, which
  "the image staging last passed" is not (red team round 1, F1).
- **Production's last deployed:** the `head_sha` of the newest CI run on a
  push to `main` whose `Deploy production / API to Container Apps` job
  concluded `success`. That job ends on the gate, so once it passes the new
  revision serves, whatever the web job does after it. Read from GitHub's
  runs and jobs with `actions: read`, with no Azure login (lead's call 8).
  A promotion applies every migration `main` lacks while this image serves,
  so a column read removed in one PR and dropped in a later one breaks
  production if both land in the same promotion, though each PR passed
  against its own base.
- **Past TYRE-434:** production's image is checked only once that sha has
  TYRE-434's merge commit, `f5c1b9c5f2288d430d735b5d84e37a959673d823`
  (PR #275), as an ancestor. Production's catch-up promotion to that point
  runs by the runbook's hand route (Promote to production, The route after
  TYRE-434), so until then the job checks the base image only.
- **Not followed:** a rollback dispatch of Deploy with `image_sha`. It puts
  an older image in service by hand, and the runbook already makes the
  rollback floor the owner's to hold (Roll back).

When the two shas are the same commit, one pass checks both. No production
sha found once the floor is past, or an API error, fails the job red.

### D3. The database, migrated as an environment is

Per old sha, on the job's own Postgres service (the pinned
`postgres:16-alpine` digest the other jobs use):

1. Migrate an empty database up with the old sha's `db/migrations`, through
   the pinned `migrate/migrate` image, as the `e2e` and `api` jobs do.
2. Generate and load the old sha's seeds (`002`, `003`) from the old sha's
   generators. The old tests pin figures to their own fixture, and a
   migration that fails on existing rows fails here, as it would on an
   environment.
3. Migrate up with the checked-out tree's `db/migrations` (the pull
   request's merge ref, which `actions/checkout` checks out by default, so
   develop's newer migrations come along). A failure here is a red job.

For a second old sha the database is dropped and created again first.

**The baseline.** The merge ref carries the base branch's migrations as
well as the PR's, and some of those may not have reached the old image's
environment yet: on staging for the minutes before develop's deploy, and
on production until the next promotion. A break one of them causes is not
this PR's. So when the base sha's `db/migrations` head is above the old
sha's, D3 to D5 run first on a database migrated to the base sha (the
event's `pull_request.base.sha`) in place of step 3, and the failures that
pass records are the baseline (lead's call 9). The PR is then judged only
on what fails on the merge ref and did not fail on the base. When the two
heads are equal, there is no baseline pass.

### D4. The old image answers ready

Build the old sha's API image from its own tree with its own
`api/Dockerfile`, `BUILD_SHA` set to the old sha and `SCHEMA_HEAD` to the
old tree's head (`scripts/migration-head.sh`), as the deploy builds it
(lead's call 2). Run it with `DATABASE_URL` (as `app_login`), `PORT`, and
placeholders for what the release build refuses to start without:
`PHOTO_STORE_URL=https://photos.migration-check.invalid/photos` and
`AZURE_CLIENT_ID=00000000-0000-0000-0000-000000000000`
(`api/cmd/api/photostore_release.go:21`, `api/cmd/api/photostore.go:40`).
`.invalid` never resolves (RFC 2606), so the store's startup probe fails
to a logged warning and reaches nothing (lead's call 10). An older image
that needs another variable to start fails D4 red with its own error, and
the script's list of placeholders grows. Poll `/readyz` until it answers 200 with the old sha,
`schemaDirty` false and `schemaVersion` at or above `schemaHead`: the
deploy gate's rollback-mode verdict (`scripts/deploy-gate.sh`), which is
exactly an old image on a newer, clean schema. A bounded wait; no answer
in time is a failure.

This is the part of the deploy's gate and smoke that touches the schema.
The rest of `scripts/deploy-smoke.sh` checks routing, CORS and headers
across the two deployed origins, which a migration cannot change (lead's
call 3).

### D5. The old code's reads and writes

From the old sha's tree, run its Go tests,
`go test -count=1 -tags devheader ./...` in `api/`, with the Go version the
old `api/go.mod` names and `TEST_DATABASE_URL`, `TEST_ADMIN_DATABASE_URL`
and `TEST_JOB_DATABASE_URL` set as the `api` job sets them, against the
migrated database. Those are the old code's integration tests through the
real handlers and stores, under row-level security, so every route the old
image serves runs its own SQL on the new schema. That is a superset of
"the changed tables" and needs no table-to-route map, which would drift
(lead's call 4). No `-race`, `vet` or `staticcheck`: those judged the old
code when it merged.

**Catalogue tests are skipped.** Some tests compare the code's own list
with the live schema both ways, and any additive migration that raises a
new TY code or adds an enum value fails them with the old image running
fine: `TestEveryTYCodeRaisedInSchemaIsRegistered` and
`TestEnumMirrorsMatchTheLiveSchema` today. The script holds that list by
name, passed to `go test -skip` (Go 1.20 on), each with its reason in one
line; the PR's own copy of each runs in the `api` job against the head, so
the catalogue stays checked. A route test that the old code fails on the
new schema still counts (lead's call 11). A test that fails and is of the
same kind is added to the list in the PR that meets it, with its reason.

### D6. The verdict, and the two-release escape

The job fails when D3's last step fails, when D4 fails and did not fail
on the baseline, or when a D5 test fails that passed on the baseline (each
test judged by name from `go test -json`). A failure the baseline also
had is printed as a `::warning::` naming the base branch's migrations, and
does not fail the PR. When D4 or D5 fails the PR,
the job reads the PR's body at run time through the API (`pull-requests:
read`), so a re-run after an edit sees the edit. If the body has a line

```
Two-release change: 000082[, 000083 ...]
```

naming the number of every migration the PR adds, a D4 or D5 failure
becomes a `::warning::` and the job passes. A D3 failure, or any failure
of the job's own steps (no sha, a build, the API read), never does. The
body is written to a file and read by the script; it is never interpolated
into a `run:` line.

### D7. Where the logic lives

A script, `scripts/migration-compat.sh`, holds the decisions: choosing the
old shas (D2), reading the readiness answer (D4), and parsing the body
line (D6). The workflow job calls it. A stub test,
`scripts/migration-compat.test.sh`, covers each branch with a stubbed `gh`
and `curl`, the way `scripts/deploy-gate.test.sh` and
`scripts/deploy-smoke.test.sh` stub theirs, and joins `make test` and the
`infra` job as they do. The job declares its own permissions:
`contents: read`, `actions: read`, `pull-requests: read`. A
`timeout-minutes` with its reason, as every job carries (TYRE-478).

### D8. The probe (G6)

During implementation, once the job is built and before the implementer
reports ready, the lead pushes a throwaway branch on top of this one
carrying two commits, each a migration: first one that adds a nullable
column (the job must pass), then one that drops a column the old image
reads, such as one `api/internal/store` selects (the job must fail). The
implementer writes both commits on a local branch named `TYRE-508-probe`;
the lead pushes commit 1 alone, then the branch, and opens a draft pull
request titled without a ticket key, "probe: migration compatibility
check, do not merge". The lead sends the implementer the two runs' URLs,
verdicts and timing, closes the draft and deletes its branch; the
implementer sizes the job's timeout from them. The probe runs before the
review loop so that the timeout commit is reviewed (lead's ruling, red
team round 1 F9). When this PR opens, its body records both run URLs and
their verdicts. This PR itself adds no migration, so on it the job shows
skipped, which is G1's other half.

### D9. Docs

- `db/CLAUDE.md` gains one line under Schema changes are migrations naming
  the check and pointing at the runbook's rule. The file is at 199 lines
  and must stay under 200 (CLAUDE.md, Code style), so a line elsewhere is
  tightened in the same edit.
- The PR template's Migration item says CI checks it and how to name a
  two-release change.
- The runbook's What this order rests on says the CI job checks the rule,
  in place of "The pull request template asks this".
- ADR-0028's Bad consequence "The running image tolerates the new schema
  on staging too" gains a dated amendment line naming this check.

## Constraints

- Every action pinned to a commit sha; every image by digest (TYRE-50).
- The job reads `GITHUB_TOKEN` scopes only; no secret.
- `make check` exits 0. `make infra-lint` runs actionlint on the workflow
  and requires a `timeout-minutes` on every job (TYRE-478). The new test
  joins `make test` and gets its own step in the `infra` job, as each
  `deploy-*-test` has.
- Comments follow `docs/comments.md`: one constraint per comment, with its
  ID (TYRE-508, ADR-0028).

## Lead's calls

1. **Both environments: the base commit for staging, production's last
   deployed image once past TYRE-434.** The runbook's rule covers staging
   too ("on staging as on production", What this order rests on). The base
   commit replaced "staging's last passed" by owner ruling U313, after red
   team round 1's F1 showed the latter lags develop for the length of a
   deploy. Source: `docs/runbooks/environment-release.md`, What this order
   rests on; U313 on TYRE-508.
2. **Rebuild the old image from its commit instead of pulling it.** The PR
   job may not hold a registry credential (TYRE-438, ADR-0028). The
   Dockerfile pins its base images by digest and `go.sum` pins every
   module, so the same commit builds the same program. Source:
   `api/Dockerfile:4`, `.github/workflows/deploy.yml` (Build and push
   images).
3. **The schema-touching part of the smoke only.** `/readyz` is the one
   gate and smoke read that touches the database; the rest needs the
   deployed web origin and checks headers. Source: `scripts/deploy-smoke.sh`,
   `scripts/deploy-gate.sh`.
4. **The old commit's own integration tests are "the reads and writes".**
   Cloud Foundry's controller runs the old code's unit tests against the
   schema the new code builds, on every change under `db/migrations/`
   (https://github.com/cloudfoundry/cloud_controller_ng/blob/main/.github/workflows/unit_tests_backwards_compatibility.yml),
   and Google's write-up of the same pattern runs the production version's
   tests against a migrated clone
   (https://medium.com/google-cloud/automatic-database-compatibility-testing-7534e32476eb).
   A failure the PR causes on purpose, such as a SQL function whose answer
   changed, is named by the author through D6 as the old image's real
   behaviour on the new schema.
5. **The verdict line is read live.** A re-run of a failed job reuses the
   event's payload, so a body edit would not be seen; the API read is.
   Adding `edited` to the workflow's triggers would re-run every job on
   every body edit. Source:
   https://docs.github.com/en/actions/managing-workflow-runs-and-deployments/managing-workflow-runs/re-running-workflows-and-jobs
6. **Seeded from the old commit.** The environments hold data, and a
   migration that cannot run on existing rows is the commonest break that
   an empty database hides. The seeds are the data the old tests pin.
7. **The probe on a throwaway draft PR.** A probe migration on this
   branch would leave an added and a removed migration in `develop`'s
   history; on a branch of its own, it leaves nothing.
8. **The API deploy job's success marks production's serving image, not
   the run's.** A run can activate the new revision and then fail in the web job or the
   web smoke; the database is then migrated and the new image serves.
   Source: `.github/workflows/deploy.yml` (the `api` job ends on the Gate
   step; `web` needs `api`).
9. **A baseline, run only when the base branch is ahead of the old
   image.** Without it, a migration already merged but not yet deployed
   fails every other migration PR, and once one PR passes through the
   two-release escape, every later PR fails production's check until the
   next promotion, which has been weeks apart. The skip when the heads are
   equal keeps the common staging case to one pass. Source: a
   `pull_request` run checks out the merge of the PR into the base's
   current head
   (https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request),
   so the merge ref holds every base migration.
10. **Placeholders that resolve nowhere.** The anti-goal is reaching a
    deployed resource; a name under `.invalid` cannot. Source: RFC 2606,
    section 2 (https://www.rfc-editor.org/rfc/rfc2606#section-2).
11. **Skip the catalogue tests by name.** They check that the code and the
    schema list the same codes, which every additive migration changes by
    design, so without the skip the escape would be used on most migration
    PRs and mean nothing. Source:
    `api/internal/httpapi/refusal_internal_test.go:825`,
    `api/internal/httpapi/admin_internal_test.go:19`; `go test -skip`,
    https://pkg.go.dev/cmd/go#hdr-Testing_flags.

## Left to the builder

- Whether `changes` and the check are two jobs or one with a step-level
  skip, so long as the check shows as skipped when nothing is added.
- How the old tree is laid out on the runner (`git worktree` or
  `git archive`), and whether Go's module cache is shared between the two
  trees.
- The `/readyz` wait's bound and poll, and the job's `timeout-minutes`,
  sized from a real run.
- Which column the probe drops, so long as the old image's code reads it
  on a path its tests cover.
- The test file's cases, one per branch of D2, D4 and D6.
