# ADR-0028: Every deploy migrates its database first, through a Container Apps job

- **Status:** Accepted (owner, 8 Dec 2026, U284, with the approval of
  TYRE-434's spec)
- **Date:** 2026-12-08
- **Deciders:** Rourke
- **Related:** TYRE-434 (this record), TYRE-433, TYRE-437, TYRE-438 ·
  ADR-0017, ADR-0025 · owner rulings U280 and U284, U94 superseded ·
  NFR-AVL-003, NFR-MNT-006, NFR-PRV-007 · CLAUDE.md rule 1 · spec
  `docs/superpowers/specs/2026-12-08-migrate-first-deploy-design.md`

## Context

A merge to `develop` deploys staging, but the migrate was a hand step, and
it kept being missed. 000067 waited eleven days, 000069 a day, 000072 and
000073 until someone asked. In that gap staging ran new code on an old
schema, and requests that needed the new schema failed while the gate stayed
green, because `/readyz` only pinged. Production had the same gap in a worse
form: its order, migrate and then promote, was a runbook step that nothing
checked (TYRE-433). Owner ruling U280 made the migrate a step of every
deploy, on both environments, from the same pipeline. It supersedes U94,
which kept the hand step and asked only for a guard.

What makes the how non-obvious:

- **The migrating role bypasses row-level security.** Migrations run as
  `tyreadmin`, so whoever can reach its password can read every tenant's
  rows (rule 1). TYRE-438 took that reach away from the deploy identity,
  and TYRE-437 keeps npm's dependency code out of any job that holds a
  token.
- **The repo is public, and a failed statement's error quotes a row.**
  `migrate` prints the Postgres error with its detail. Probed with the
  pinned image, a duplicate key printed the email it collided on. A job's
  console lines go to Log Analytics, and a job line never carries an
  error's text (NFR-PRV-007; `api/CLAUDE.md`, The job subcommand).
- **Build once.** Production runs only an image staging passed, by digest
  (ADR-0017, U140), so whatever carries the migrations must follow the same
  rule.
- **The deploy identity is narrow.** Its custom role writes container apps,
  jobs and deployments, and no role assignment, Postgres setting or storage
  key (U241).

## Options considered

### Option A: a Container Apps job that runs a migrate image built for the commit

The deploy builds `tyre-migrate:<sha>`, the pinned `migrate/migrate` image
with that commit's `db/migrations` and a small entry script, beside
`tyre-api:<sha>`. A manual job, `caj-migrate-<env>`, runs it under its own
identity, which reads the admin password from Key Vault as `PGPASSWORD`.
The runner never holds the password, and production takes the migrations by
digest as it takes the API. **Its real downside:** a second image to build,
record and pin, and a deploy identity that can start a job holding the
admin password.

### Option B: one image

Copy the `migrate` binary and the migrations into the API image and run the
job from it, as the daily job does (ADR-0025). The existing digest pin and
staging record would cover the migrations for free. **Its real downside:**
the binary is 61 MB, which would more than triple an image that staging
pulls on every cold start, and the API's runtime image would carry a schema
owner's tool it must never run.

### Option C: the API migrates when it starts

**Its real downside:** the API connects as `app_login` and must never hold
the admin's credential (rule 1), and two replicas would race.

### Option D: the GitHub runner runs `migrate` itself

**Its real downside:** the runner would need the admin password and a
firewall rule for GitHub's address ranges, which is the reach TYRE-438
removed.

### Option E: keep the hand step and add only the guard

U94's scope. **Its real downside:** the step is still missed, and only
production would be checked. U280 superseded it.

## Decision

Every deploy runs `caj-migrate-<env>` to the commit's head before the API's
template applies, stops red on a failed or dirty migrate, and gates the new
revision on `/readyz` reporting the database at the image's head; staging's
job logs `migrate`'s output in full, and production's logs only the exit
code and the version.

## Consequences

**Good:**

- No hand step. A merge that carries a migration leaves staging at it, and a
  promotion of `main` does the same for production after the owner's
  approval.
- A failed migrate stops the deploy before any revision changes, and the web
  job, which needs the API's job, does not run.
- `/readyz` carries `schemaVersion`, `schemaDirty` and `schemaHead`, and the
  gate reads them from the new revision only, since the old one answers
  through the same address and truthfully reports a database ahead of its own
  head. The release record reads the version from a URL.
- Production runs only migration files staging ran, by digest.

**Bad:**

- **A start can reach the job's secrets.** Microsoft's jobs page says
  "Permission to start a job can provide access to that job's secrets." A
  start can replace the job's template for one execution, and the role can
  write the job, so anything that holds the deploy identity's token can run
  a container of its choosing with the admin password. TYRE-438 took that
  reach away, and U280 gives a narrower form of it back, because a pipeline
  that migrates is a pipeline that runs SQL as the schema owner. What still
  holds: no long-lived secret exists, since the token comes from OIDC, only
  in the two deploy jobs, and only from `develop` or `main`; npm runs in a
  job with no token (TYRE-437); production's deploy waits for the owner's
  approval (U201); the role still cannot reset the admin password, list
  storage keys or write a role assignment.
- **The migrate identity reads every secret in `kv-tyre-<env>`.** Secrets
  User is granted at vault scope, as Microsoft advises, so it reaches
  `pg-app-login-password` and `pg-app-job-password` beside the admin
  password, which are lesser credentials than the one it exists to use.
- **A second image to build, record and pin.** `tyre-migrate:<sha>` carries
  its own staging record, and production's guard admits it by that record
  alone.
- **A production failure's error is read by hand.** Production's log holds
  `migrate-entry: up exited <n>` and `migrate-entry: version <v>` only. To
  see the error, the owner judges what the failed file left, forces the
  version back and runs `up` from their own terminal.
- **A dirty version stops every deploy to that environment until cleared.**
  On staging, every merge's deploy is red until the fix lands (spec 5.9).
- **The running image tolerates the new schema on staging too.** Between the
  job and the new revision, the old image serves on the new schema, which was
  already production's rule (spec 5.8).
  *(Amended 2026-12-13 by TYRE-508: CI's `Migration against the serving image` job runs the release build and own integration tests of each pull request's base commit, and of production's image once production is past TYRE-434, on that pull request's schema, so the rule is checked before a merge (U313).)*
- **The release window binds at the approval, and nothing checks it.** The
  migrate runs when the owner approves the `deploy-prod` jobs, so a promotion
  that carries a migration is approved only outside 06:00 to 18:00 SAST
  (NFR-AVL-003). The check before the push stays as an early warning.
- **A migration that needs a hand check between files ships in a release of
  its own,** since the job migrates to head in one run.

**Revisit when:** a migration role narrower than `tyreadmin` exists
(TYRE-437's follow-up), or a VNet lands (TYRE-61).
