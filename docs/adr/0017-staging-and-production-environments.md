# ADR-0017: Staging holds no real data; production is a second environment

- **Status:** Accepted.
- **Date:** 2026-10-09
- **Deciders:** Rourke
- **Supersedes:** ADR-0005 (environments and hosting)
- **Related:** ADR-0004 (branching; this closes its revisit trigger) ·
  ADR-0002 (region) · ADR-0016 (identity) · TYRE-397, TYRE-79, TYRE-368,
  TYRE-374, TYRE-203, TYRE-305 · owner rulings U89, U116, U117

## Context

ADR-0005 runs one Azure environment, named staging, and makes it production
for the pilot. That saved a second database bill while the pilot had no
users. Three things have changed since then.

- **Real data is close.** The pilot tenant's drivers are about to capture
  real readings, and readings are append-only (rule 3). Anything written
  beside them stays there. The environment that holds them also holds
  Sandbox Fleet, the Appendix E and J fixture and the suite's probe residue
  (TYRE-374). The owner has ruled that staging must never hold real user data
  (U116, TYRE-79 comment 13569).
- **Deploy bugs only show in Azure.** TYRE-79 is a deploy that went green
  over a crash-looping revision. A missing secret binding, a wrong setting
  or a static web app route can only be found by deploying. With one
  environment, the first place to find such a bug is the one the pilot
  users are on.
- **The deploy fix cannot be tried anywhere.** `main` deploys the only
  environment, and U89 holds `main` until the first verified release. A
  change to the pipeline has no environment to run in before it releases.

A QA stage, as such, is optional for one engineer. The published practice
ties delivery performance to small batches, automated tests, deployment
automation and fast recovery, not to how many environments exist
(learn.microsoft.com/azure/well-architected/mission-critical/mission-critical-deployment-testing).
Local tests already own correctness here: Appendix E to the cent, the
Appendix J pins, RLS and the browser smoke. The pilot is meant to find
workflow bugs. Two reasons for a second environment do not depend on QA at
all: real data must not share a server with resets and experiments, and the
TYRE-79 class of bug exists only in Azure.

The forces against a second environment are cost, since the Postgres server
is most of each environment's bill, and one engineer's time. Microsoft's
Well-Architected guidance also frames staging as a stage that one artifact
is promoted through, not as a mirror of a branch
(learn.microsoft.com/azure/well-architected/operational-excellence/safe-deployments).

This does not touch the tenancy model. Tenant isolation stays in the
database (rule 1), in both environments. The split between environments is a
data-handling boundary on top of RLS, not a replacement for it.

## Options considered

### Option A: one environment, staging is production (ADR-0005)

No new cost or setup. **Its real downside:** real data sits on the server
where test data, fixture rows and deploy experiments land, and a deploy
change is first exercised in front of pilot users.

### Option B: staging for test data, production for the pilot

Staging (`rg-tyre-staging`, as it exists) holds Sandbox Fleet and the
demonstration fixture and is deployed from `develop`. A new production
environment, stamped from the same Bicep, holds the pilot tenant only and is
deployed from `main`. Staging's Postgres stays running, for the daily job
and its alert (ADR-0025).
**Its real downside:**

- It costs about R350 to R400 a month more, at the 20 Aug 2026 South Africa
  North prices. That is a B1ms server at about R264, plus about R90 of
  storage and backup. Budget the full amount. Stopping staging's server
  saves compute only while it stays stopped, and every `develop` deploy
  starts it again, as does Azure after seven days.
- It doubles the operating surface: a second deploy identity, budget, Key
  Vault and set of secrets.
- Each environment follows a branch. The guidance's concern is code that
  diverges per branch. Here `main` is only ever a `develop` commit and the
  API image is promoted by SHA, so the branch decides when, not what.

### Option C: production only, test on laptops

The existing environment becomes production and nothing else. Testing runs
locally against Sandbox Fleet. **Its real downside:** a laptop has no Entra
sign-in, no Container Apps settings and no static web app routing, so the
TYRE-79 class of bug reaches the pilot first.

### Option D: one Postgres server, two databases

Staging and production share a server, each with its own database. This
saves most of Option B's cost. **Its real downside:** the two share an admin
credential, an extension allow-list, maintenance windows and the 35 user
connections that TYRE-305 already finds tight. A staging experiment that
loads the server slows production. Real data also sits on the server that
staging's tests reach.

## Decision

We will run two environments: staging, deployed from `develop` and holding
only Sandbox Fleet and the demonstration fixture, and production, deployed
from `main` and holding only the pilot tenant's real data (Option B).

The parts of the decision, each with the alternative not taken:

- **Branches.** Every merge to `develop` that passes CI deploys staging. A
  promotion of `main` that passes CI deploys production. `main` still
  advances only by a fast-forward push of a vetted `develop` commit, never by
  a pull request (ADR-0004). U89's "first verified release" is now the first
  production release.
- **Build once.** The staging deploy builds and pushes `tyre-api:<sha>`. The
  production deploy builds no image: it deploys the tag for the commit `main`
  points at, and fails if that tag does not exist. Production therefore only
  ever runs an image that staging ran first. Recovery is the same move
  backwards: redeploying the previous SHA's tag needs no build (NFR-MNT-006).
  *Not taken:* rebuilding the API per environment, which would leave
  production running a binary staging never ran.
- **The web bundle carries no per-environment setting.** Vite bakes its
  settings in at build time. The three `VITE_AUTH_*` values are the same in
  both environments, because both use one CIAM tenant and one tyre-pwa
  registration, and the API is reached by a relative `/api`. A rebuild of
  the same commit is therefore the bundle staging ran. A setting that ever
  has to differ per environment moves to runtime configuration (a fetched
  `config.json`), never to a per-environment build. Otherwise production
  would run a frontend staging never ran, and static web app routing is a
  TYRE-79-class bug.
- **Deploy identities.** Each environment has its own managed identity, with
  Contributor on its own resource group only:
  - `id-tyre-deploy-staging` exists today.
  - `id-tyre-deploy-prod` is new.

  Each identity trusts one GitHub environment through a federated credential
  with subject `environment:staging` or `environment:production`. GitHub's
  deployment-branch rule restricts `staging` to `develop` and `production` to
  `main`.

  That rule is checked against the run's ref. A `workflow_run` trigger
  always runs as the default branch (`main`), so a staging deploy on
  `workflow_run` would be refused every time. Each deploy therefore runs as
  a job in CI's own run for the pushed branch, calling a reusable deploy
  workflow
  (docs.github.com/actions/reference/workflows-and-actions/events-that-trigger-workflows).

  Adding `environment:` to a job changes the OIDC subject, so the
  credential must exist before the workflow changes
  (docs.github.com/actions/reference/security/oidc). *Not taken:* one
  identity with both credentials, which would give either branch the right
  to deploy either environment.
- **Approval, and the guard that makes it safe.** Production's GitHub
  environment names the owner as its required reviewer, so every production
  deploy waits for their approval after the fast-forward push of `main`.
  The approval does not prove the commit was vetted: ruleset 21133437
  refuses force pushes and deletion on `main`, but a squash or rebase pull
  request into `main` is linear and passes it. So the production deploy
  refuses to run unless both of these hold:
  - the commit is an ancestor of `origin/develop`;
  - its image tag exists.

  A commit authored on `main` fails both.
- **Registry.** Both environments pull from `crtyrestaging`. Production's API
  identity gets AcrPull on it, a cross-resource-group assignment the owner
  applies. *Not taken:* `az acr import` into a production registry, about R90
  a month more. Recorded as a trade: deleting `rg-tyre-staging` would break
  production's image pulls.
- **Who applies what (U117).** In each environment, a platform template
  holds the role assignments, Postgres and Key Vault, and the owner applies
  it by hand. Contributor cannot write role assignments, and the docs give
  no exemption for an unchanged one, so this ADR assumes that a pipeline
  deploy of them fails
  (learn.microsoft.com/azure/role-based-access-control/built-in-roles/privileged).
  An app template holds the container app, with the image as a required
  parameter, and the pipeline applies it on every release. TYRE-79 makes
  that split.
- **Identity provider.** Both environments use the one Entra External ID
  tenant from ADR-0016. tyre-pwa's redirect URIs list both static web app
  origins. The isolation runs in both directions:
  - **A sandbox user signing in to production** carries a
    `platformTenantId` that production has no row for. The token-to-actor
    lookup finds nothing, and the request is refused.
  - **A pilot user who opens the staging URL** is refused too, as long as two
    rules hold:
    - **Tenant ids are never shared across environments.** Production's
      pilot tenant is created under a fresh id (TYRE-374), and staging's
      demonstration fixture keeps its own id, so the pilot user's claim
      names no tenant on staging. Even if an id did match, the actor lookup
      is by Entra `oid` against `app_user.subject` (ADR-0016), and the
      fixture seeds synthetic subjects, so the request is refused with 403.
    - **No invite is ever sent from staging to a real person.** Accepting an
      invite binds a real `oid` to a row, and on staging that row sits
      among the fixture.

  *Not taken:* a second CIAM
  tenant for staging, which would mean duplicate app registrations, claim
  mapping and user flows for one engineer to keep in step. Test users and
  pilot users share one directory, and that is accepted for the pilot.
- **Staging's database stays running.** A stopped server fails the daily
  job and raises its alert (ADR-0025). Azure can still stop it, so the
  staging deploy starts it if it is stopped, and waits until it is ready
  before it deploys.
- **Production's backups are a gate, not a step.** The pilot tenant is not
  provisioned in production until production carries the backup settings
  the NFR-BAK requirements call for (TYRE-203's Bicep half). That is a
  definition-of-done item on TYRE-397. Staging keeps 7 days, because it
  holds nothing that needs recovering.
- **Names.** Production uses the CAF names from ADR-0005 with `prod` for
  `staging`:
  - `rg-tyre-prod`, `psql-tyre-prod`, `cae-tyre-prod`, `ca-api-prod`
  - `stapp-tyre-prod`, `sttyreprod`, `kv-tyre-prod`, `log-tyre-prod`
  - `id-tyre-api-prod`, `id-tyre-deploy-prod`

  `budget-tyre-prod` is USD 50 a month, with the same alerts as staging's.
- **What ADR-0005 still holds.** Its connection-pool amendment (TYRE-184 F8,
  cited by `api/internal/store/store.go`) and its budget arithmetic apply
  to each environment's own server, unchanged. TYRE-305 corrects the pool
  figure.
- **Placement.** ADR-0005's debt carries forward unchanged: both environments
  run in BAC's sponsorship subscription and tenant, and must move before any
  external tenant is onboarded.

## Consequences

**Good:**

- Real personal information exists in one place only. POPIA exposure from
  test work, fixture loads and deploy experiments drops to nothing.
- Every pipeline change runs on staging first, including TYRE-79's own.
- Staging can be reset, reseeded or torn down without asking anyone.
- Production only runs images staging already ran.

**Bad:**

- About R350 to R400 a month more. Budget the full amount, since every
  `develop` deploy restarts staging's server. It stays under the
  agreement's R3,500 cap.
- Staging is a gate only once something tests it after each deploy. The
  revision check and `/readyz` (TYRE-79) prove the right image is serving.
  A post-deploy smoke test against the staging URL, and a read-only one
  against production, are their own ticket.
- Two of everything to keep in step: identities, secrets, budgets, migration
  runs (TYRE-368's runbook runs once per environment) and Confluence state.
- Stopping staging is a manual habit, and Azure undoes it weekly.
- A deploy to staging must first wait for the server to start.
- A fix reaches production only through `develop` and staging. No hotfix
  path skips them.
- One CIAM directory holds test and real users.
- Production depends on a registry in staging's resource group.

**Revisit when:** the first external tenant signs (move both environments out
of the sponsorship subscription, and give production its own registry and
CIAM tenant); the stopped-server habit fails often enough that staging's cost
saving is fiction; or a second engineer joins, which makes a reviewer on
production deploys worth its click.

**Amended 2026-10-16 (TYRE-51, U137):** the API is not reached by a relative
`/api`. Its origin is the first setting that differs per environment, and it
moved to a fetched `config.json`, as "The web bundle carries no
per-environment setting" prescribes (ADR-0019).

**Amended 2026-10-19 (TYRE-397, U139):** production as built.

- **Production's API stays awake.** `minReplicas` is 1 in production, for
  about R100 a month, so the first driver of the day does not wait on a cold
  start. Staging keeps 0. `maxReplicas` stays 2 in both, the bound the rate
  limiter's per-process counters assume.
- **Production's backups.** 30-day retention (NFR-BAK-002, 003) and
  geo-redundant backup to South Africa West (NFR-BAK-005, NFR-PRV-008),
  fixed by production's first platform apply. Blob versioning, blob soft
  delete and container soft delete at 30 days in both environments
  (NFR-BAK-007). `CanNotDelete` locks on production's server and storage
  account, since deleting a flexible server deletes its backups. The lock
  blocks deletes only: the runbook's firewall update and server start or
  restart still run. Each environment's values live in a committed param
  file, `infra/platform.<env>.bicepparam`.
- **The deploy identity's read grant.** `id-tyre-deploy-prod` holds AcrPull
  on `crtyrestaging` beside Contributor on its own group. AcrPull alone is
  enough for `az acr login`: when the identity cannot list the registry,
  the CLI falls back to `<name>.azurecr.io` (`_get_credentials` with
  `get_login_server_suffix()`) and exchanges its Entra token on the data
  plane, which AcrPull covers. If a deploy shows otherwise, Reader on the
  registry is the recorded remediation (runbook, Production bring-up
  step 2).
- **Staging's record, not the tag.** Approval's second condition, "its
  image tag exists", is stronger now: production admits an image only when
  `tyre-api:<sha>-staging-passed` exists with the same digest as
  `tyre-api:<sha>`. Staging writes that record in the commit's own run,
  never a rollback's, after its gate and smoke pass and only while its API
  still runs that image. The workflow pushes `tyre-api:<sha>` once, so it
  never moves the tag to an image staging did not pass, and production runs
  the image by the digest the guard checked
  (`tyre-api@sha256:<digest>`), so a hand push to the tag never reaches a
  restart or scale-out (U140). A production rollback must name a commit
  `main` has had and carry the same record (`scripts/deploy-guard.sh`).
- **A re-run cannot move an environment back** (TYRE-403). A re-run whose
  commit is no longer its branch's head is refused in both environments.
  Going back is only by rollback dispatch.
- **Release order.** Production migrates first, then `main` is promoted,
  so every migration must leave the schema usable by the image production
  runs; one that cannot ships in two releases. A release that carries a
  migration goes out outside 06:00 to 18:00 SAST, and production's server
  has a custom maintenance window, Sunday 02:00 to 03:00 SAST
  (NFR-AVL-003). Staging keeps a system-managed window, so it takes each
  update first. TYRE-434 adds the deploy's check of production's schema.
- **BAC's account starts empty.** Production holds no tenant at its first
  release. BAC's account is created at TYRE-321's live onboarding, not
  provisioned with this ticket, and none of BAC's earlier data goes in.

**Amended 2026-10-19 (TYRE-435, U142):** each environment has two vaults.

`kv-tyre-api-<env>` is the API's and holds `database-url` alone; the API
identity's only Key Vault role is Secrets User on it. `kv-tyre-<env>` keeps
`psql-admin-password` and `pg-app-login-password` and is the owner's. The
reason: `tyreadmin` bypasses RLS, so a vault-wide grant on one shared vault
let anything acting as the API read every tenant's rows (rule 1), and
Microsoft recommends a vault per application per environment with roles at
vault scope. The Names list above stays as it is; this amendment adds
`kv-tyre-api-staging` and `kv-tyre-api-prod`. See
`docs/superpowers/specs/2026-10-19-api-own-vault-design.md`.

**Amended 2026-11-03 (TYRE-321, U166):** production's geo-redundant backup
cannot be restored by us. A geo-restore goes only to the paired region,
South Africa West, which is closed to this subscription, and the owner ruled
not to ask Azure to open it (TYRE-321 comments 14110 and 14113). So
NFR-BAK-005 and NFR-BAK-006 cover failures recovered by a point-in-time
restore inside South Africa North, and a region-wide outage waits for the
region (SRS errata, TYRE-321). The geo-redundant backup stays: it costs
nothing at pilot size, and changing it means rebuilding the server.

**Amended 2026-11-13 (TYRE-473, U201):** the `production` environment requires the owner's review (read 13 Nov 2026), so "no required reviewer" and "Not taken: a reviewer click per release" in the approval bullet no longer hold. The `deploy-prod` jobs wait in the run's "Review deployments" box.

**Amended 2026-11-18 (TYRE-371, U232):** staging's database stays running.
A daily job and the alert on it (ADR-0025) are trustworthy only while the
database is there: a stopped server fails the nightly run and raises the
alert. So the Decision bullet "Staging's database is stopped while idle",
and the Bad entries on stopping it as a manual habit and on a deploy
waiting for the start, no longer describe staging. The cost is the full
compute the Bad list already budgets, about R350 to R400 a month. Azure can
still stop a server, so the staging deploy keeps its start step.

**Amended 2026-11-19 (TYRE-438, U241):** each deploy identity holds a custom
role on its own resource group in place of Contributor. Contributor could set
a new `tyreadmin` password and list the storage keys, and the web build ran
npm in a job that could ask for its token, so a compromised npm package could
get round RLS (rule 1, pilot audit B43). `infra/platform.bicep` declares one
role per environment, `TyrePlatform deploy <env>`: `*/read` and the writes
the deploy makes, with no Postgres write, storage key or authorization write.
"Who applies what" still holds, since the role writes no role assignment, and
the registry grants are unchanged. The Decision bullets "Deploy identities"
and "Who applies what", the start "which Contributor permits", and the
TYRE-397 amendment's "beside Contributor on its own group" read as this
amendment says; the custom role carries the server start. Every deploy also
checks the API identity's roles before it changes anything
(`scripts/deploy-roles.sh`), and npm runs in a job without the token. See
`docs/superpowers/specs/2026-11-19-deploy-role-check-and-identity-hardening-design.md`.

**Amended 2026-12-08 (TYRE-434, U280, U284):** every deploy migrates its
database through `caj-migrate-<env>` before the API's template applies, and
the gate checks that `/readyz` reports the database at the image's head
(ADR-0028). So the Release order bullet's "Production migrates first, then
`main` is promoted" and "TYRE-434 adds the deploy's check of production's
schema" read as ADR-0028 says. The migrate runs when the owner approves the
`deploy-prod` jobs, so a promotion that carries a migration is approved only
outside 06:00 to 18:00 SAST (NFR-AVL-003); the check before the push stays as
an early warning. A rollback still runs no down migration (NFR-MNT-006).
