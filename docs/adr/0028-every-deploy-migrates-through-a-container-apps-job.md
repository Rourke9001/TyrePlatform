# ADR-0028: Every deploy migrates its database first, through a Container Apps job

- **Status:** Accepted
- **Date:** 2026-12-08

## Decision

- Every deploy runs `caj-migrate-<env>` before the API changes. The job runs an image that
  holds that commit's migrations, and brings the database to the newest one.
- A failed migration stops the deploy. The API stays on its old revision and the web is not
  shipped.
- The deploy then waits until the new revision's `/readyz` reports the database at the
  image's own version, and clean. `/readyz` answers ready on a ping alone, so the old
  revision stays in service while the database is ahead of it.
- Production runs only the migration image that staging passed, by digest.
- The job has its own identity, the only one that a deploy uses to read the admin password.
  Staging logs the migration in full. Production logs only the exit code and the version.
- A rollback runs no migration. No environment runs a down migration. Recovery is a new
  migration or a restore.

## Why

- Migrating by hand kept being forgotten. Staging then ran new code on an old schema, and
  every check stayed green.
- **The admin password must not reach GitHub or the API,** because that login bypasses
  row-level security.
- **An error from Postgres can quote a row.** GitHub's logs here are public, so the job's log
  is never printed there, and production keeps the error out of its own log too.
- Putting the migrations in the API's image was the nearest other choice. It lost because
  the tool is 61 MB, which staging would pull on every cold start, and because the API
  would carry the schema owner's tool.

## What this rules out

- A migration that breaks the image already running. That image serves on the new schema
  until the new revision is ready, and an older one does after a rollback. Such a change
  takes two releases. CI tests each new migration against the code of the pull request's base commit
  and, once production's own deploy migrates this way, against production's. It skips only
  the tests that compare the code's lists with the schema's: a failing route test is a real
  break.
- A check by hand between two migrations of one release. The job runs them all, so a
  migration that needs one ships in its own release.
- The API migrating when it starts.
- Loosening what guards the deploy identity's token, because the jobs that hold it migrate
  the database. It exists only in the two deploy jobs, comes from OIDC and is never stored.
  npm never runs in a job that holds it, and production's jobs wait for the owner's
  approval.
- An automatic retry or forced version after a failure. A person first reads what the failed
  file left behind.
- Approving a production release that carries a migration between 06:00 and 18:00 South
  African time (NFR-AVL-003). The migration runs at the approval, not at the push.

Look at this again when a role narrower than the database admin can run the migrations, or
when the environments move onto a private network (TYRE-550).
