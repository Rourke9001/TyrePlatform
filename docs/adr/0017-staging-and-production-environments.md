# ADR-0017: Staging holds no real data; production is a second environment

- **Status:** Accepted. Supersedes ADR-0005
- **Date:** 2026-10-09

## Decision

- **Staging** deploys from `develop` and holds only Sandbox Fleet and the demonstration
  tenant. **Production** deploys from `main` and holds only real fleets. Both come from the
  same Bicep templates.
- **Build once.** Staging builds each image. Production builds none. It runs an image by its
  digest, and only one that staging recorded as passed. The commit must be on `develop`.
- **One web bundle.** It carries no setting that differs between environments. Such a
  setting goes in `config.json`, which the web fetches when it starts (ADR-0019).
- **The owner approves each production deploy** in GitHub, after `main` is pushed.
- **Going back is a rollback dispatch.** A re-run of an old run is refused.
- **Two kinds of template.** The pipeline applies the app and migration templates on a
  deploy. The platform template holds the roles, Postgres and the vaults. It is applied by
  hand, in a session the owner is present in, and never by CI.
  `docs/runbooks/environment-release.md` says which steps are the owner's alone.
- **Separate identities.** Each environment's deploy identity can change its own resource
  group only. Production's can also pull images from the registry in staging's group.
  Neither has a right to set the database admin's password, read storage keys or grant a
  role.
- **Two vaults in each environment.** The API's holds only the connection strings that the
  API and the daily job use. The passwords stay in the owner's vault, which the API cannot
  read. Every deploy checks the API's roles before it changes anything.
- **Sign-in guards each service, not a private network.** Storage refuses public files and
  account keys, the vaults admit Entra roles only, and row-level security binds the API's
  database login. TYRE-550 adds the private network before the first paying customer.
- **One registry and one sign-in tenant** serve both environments. A tenant's id is never
  the same in both, and no invite goes from staging to a real person, so a user of one
  environment is refused by the other.
- **Staging's database is never stopped to save money.** Production keeps one API replica
  awake, so the first driver of the day does not wait. Staging's API scales to zero.
- **Connections.** The API's pool is 7 per replica and the daily job's is 2. Azure gives this
  server size 50 connections and keeps 15. A rolling deploy runs four replicas, so the peak
  is 4 x 7 + 2 = 30 of 35, or 32 if two runs of the job overlap. The rest are for the
  migration and an admin session. `scripts/check-limits-contract.mjs` refuses a pool or a
  replica count past that. Read the server's own limits before you change its size.

## Why

- **Readings are never deleted,** so real ones cannot share a database with test data,
  resets and experiments.
- **Some faults show only in Azure:** a missing secret, a wrong setting, a route. Without
  staging, the pilot's drivers would find them. Container Apps also keeps the old revision
  serving when a new one fails, so a health check alone stays green. The deploy therefore
  waits for the new revision to answer by name.
- **The admin login bypasses row-level security.** Whatever can read its password can read
  every fleet, so in a deploy only the migration job is given it (ADR-0028).
- **The daily job and its alert need a database that is running** (ADR-0025).
- **Spending has a limit.** The pilot agreement caps what infrastructure and outside services
  cost in a month, and more needs written approval (Confluence, POC Scope and Working
  Agreement, section 16). Two environments fit under it. Read it before you add one or choose
  a larger size.
- One server with two databases was the nearest other choice. It lost because the two would
  share an admin login, the connection limit and each other's load.

## What this rules out

- Real people's data on staging, and test data on production.
- A hotfix that skips `develop` and staging.
- A build of the API or the web that differs between environments.
- Starting a deploy from a `workflow_run` trigger. It runs as the default branch, and each
  GitHub environment admits one branch only, so staging would be refused.
- Deleting staging's resource group: production pulls its images from the registry there.
- A promise to recover from an outage of the whole region. The backup copy in South Africa
  West cannot be restored from this subscription, and the owner chose not to ask Azure to
  open that region. Such an outage waits until the region is back.

## Still to do

Both environments sit in the pilot customer's sponsored Azure subscription. They move out
before any other customer comes on. At that point, give production its own registry and
sign-in tenant.
