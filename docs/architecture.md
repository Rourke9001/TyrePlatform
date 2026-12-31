# Architecture

How the parts fit. The ADRs, listed at the end, say why each was chosen and what it costs.

## Shape

```
   phone (PWA) or browser
   online-first reads, durable submit outbox
        │                         │
        │  loads the app and      │  calls the API at the Container
        │  /config.json           │  App's own origin over CORS
        ▼                         │  (ADR-0019). HTTPS. An Entra
   ┌──────────────────────────┐   │  External ID access token as a
   │  Azure Static Web Apps   │   │  bearer (ADR-0016). The dev
   │  React + Vite: capture   │   │  header resolver exists only in
   │  app, manager dashboard  │   │  -tags devheader builds
   └──────────────────────────┘   │
                                  ▼
   ┌─────────────────────────────────────┐
   │  Azure Container Apps  (Go)         │   scale-to-zero
   │  auth → actor context → handlers    │
   └──────────────────┬──────────────────┘
                      │  pgx, one transaction per request
                      │  set_config app.tenant_id + app.actor_id
                      │  role read from app_user, never from a claim
                      ▼
   ┌─────────────────────────────────────┐
   │  Azure Database for PostgreSQL 16   │
   │  RLS · valuation fns · exception    │
   │  views · append-only grants         │
   └─────────────────────────────────────┘

   The API's own managed identity also writes and reads the
   photographs' bytes in Blob Storage (container `photos`, Storage
   Blob Data Contributor on that container alone). Nothing else
   reaches it: a phone uploads to the API and the office reads
   through it (ADR-0026, TYRE-152).
```

## Where logic lives

The database is the domain model. Valuation, the exception rules, the governing tread and tenant
isolation are functions, views, constraints and policies in PostgreSQL, for three reasons:

1. **One implementation can be exact to the cent.** FR-VAL-006 asks for a 2021 valuation to be
   reproduced to the cent. A second copy of the sums in Go would end that.
2. **Isolation must survive a bug in the application.** A policy holds when a handler forgets its
   `WHERE tenant_id`.
3. **Records must stay as they were written.** The app role has no right to change a reading.

The dashboard shows each figure as `GET /api/dashboard` sends it. The phone is the one exception: it
warns from its own copy of the thresholds, because it cannot wait for the network
(`web/src/capture/warnings.ts`).

`app.estate_valuation` adds up the fleet's value at a date, by unit, depot, size, brand and pattern.
Its split by operating group is true for the present only, because a unit holds only its present
group. `app.v_estate_valuation` is that function for the current UTC day.

## A request

`api/internal/store` runs each request in one transaction. `InActorTx` binds `app.tenant_id`, finds
the user by the token's subject under row security, and binds `app.actor_id`. Role, depots and
whether the user is active come from the database, never from the caller. `InTenantTx` binds the
tenant alone, for the daily job and the pass that follows an event. `InActorSnapshot` is the
read-only form of `InActorTx` for a page of figures that must agree: every query in it reads the
same instant.

Both settings last for the transaction only, so a pooled connection cannot carry one tenant's
context into the next request. When they are unset they read as NULL, which matches no row: a
request that skips this step sees nothing (ADR-0011).

`httpapi.unitSource` is the one place a handler chooses which units the person may see, by
`auth.Actor.Scope` (ADR-0006). A route that reaches a unit through another row, such as a trip, an
inspection or a fitment, is judged by that unit.

A refusal is `code` and `message` (ADR-0012). `api/internal/httpapi/refusal_codes.json` lists every
code, its status and what it means.

An edit of a unit sends `seen`: what each field it changes showed when the person began. The API
locks the unit and compares. If somebody changed one of those fields since, nothing is saved
(`unit_changed`). Tags are merged instead.

## Exceptions

`app.reading_findings` holds the rules about a tyre, and `app.v_exception` lists what they find in
each unit's newest inspection. What a manager works on is a stored record of each of its rows
(ADR-0027). `app.evaluate_exceptions()` closes, refreshes and raises the records, after each submit,
void, removal and rotation, and once a day for every fleet. A pass that fails is logged and leaves
its records to the next one.

## Rate limits (NFR-SEC-007)

The limit for each address reads the caller from `X-Forwarded-For`, counted from the right by
`TRUSTED_PROXY_HOPS`. It is 1 in `infra/app.bicep`, for the ingress of Container Apps. A CDN or a
gateway put in front of it makes it 2. Left too low, every caller shares one limit, and too high, a
caller can choose their own address.

Photograph uploads have limits of their own, so a phone that sends its photographs never uses up
what its inspections need.

## Capture

The phone reads online and holds an inspection until the server has it (ADR-0009). Each held one
carries the driver who made it and is sent only under that driver's session. `client_uuid` makes a
second send harmless. Photographs wait in their own queue and go after their inspection (ADR-0026).

A submit is judged over the time it was captured in, not the moment it arrives. Every unit it names
must be one the driver could capture then (`app.actor_could_capture`), and it must cite a task on
one of its units (`app.submit_cites_task`). A replay of the driver's own stored capture is answered
as stored, whoever has the unit now. A user who sees the whole tenant meets neither check.

The read that opens a capture, `GET /api/capture/vehicles/{id}`, judges at now. A resumed draft
sends its `startedAt`, and is judged over the same window its submit will be. So a trip that ended
while the draft was on the phone does not strand it.

## Environments

| | |
|---|---|
| Local | docker-compose Postgres 16 on :5433. Same major version as production so RLS and `security_invoker` behave identically. |
| CI | GitHub Actions. Ephemeral Postgres service container. The verification suite is the gate. |
| Staging | Deploys from `develop` through CI's `deploy-staging` job, which calls `.github/workflows/deploy.yml` with `target` staging. The deploy migrates through `caj-migrate-staging` first (ADR-0028). The gate is `scripts/deploy-gate.sh` (ADR-0017). |
| Production | Deploys from `main` through CI's `deploy-prod` job, the same workflow with `target` prod, which migrates through `caj-migrate-prod` first (ADR-0028). `scripts/deploy-guard.sh` refuses a commit not on `develop` and an image staging did not pass (ADR-0017). It was brought up on 20 Oct 2026 (`docs/runbooks/environment-bring-up.md`). |

Each environment runs `caj-daily-<env>`, a Container Apps job on the API's
image (`api job daily`), at 22:15 UTC. It connects as `app_job`, lists the
ACTIVE tenants through `app.active_tenant_ids()`, and runs each tenant's
daily steps in one transaction bound to that tenant. An alert on the
absence of its `daily_job_succeeded` line emails the owner (ADR-0025,
`docs/runbooks/environment-release.md`, Read the logs).

## Observability (TYRE-507)

Every request writes one `request` line when it finishes, with `method`,
`route` (the route's pattern, never the path), `status`, `duration_ms` and
`request_id`, and the `tenant` when an identity was accepted. Its level is
`INFO` below 500, `ERROR` at 500 and `WARN` for the other 5xx, so the
alert counts our own failures and not a dependency's. A failure the client
left before, by a dropped connection or its own deadline, is not ours: it
is answered 499, which the request line logs at `INFO`, and
`writeFailure`'s own line for it is `WARN`. A photograph's upload
abandoned during the store write is the exception: it is answered 503, as
the store's own failure is. The API bounds a request's own work from the
moment its body has arrived, below the phone's own deadline for it: 10
seconds, or two minutes for a photograph (`boundRequests`, and
`photoTxBound` for an upload), so a database that stalls is a 500 and not
a client that left, and a slow uplink is neither.
The bound is not a promise to answer before the phone gives up: a slow
body, the COMMIT's own two seconds and the after-event exception pass fall
outside it. A COMMIT still running at its two seconds is ended and answered
500, though it may have landed (`commitBound`). A passing `/healthz` or `/readyz` writes none.

The request id is generated by the API and never taken from the caller. It
rides in the context, `internal/reqlog`'s handler adds it to every line a
request writes, and the response returns it as `X-Request-Id`. A handler's
panic is recovered by middleware: it logs the value's type and stack, and
answers the envelope's 500 (ADR-0012).

Two rules email the owner: the daily job's missing success line (ADR-0025),
and any `ERROR` line from the API. The request line and the actor
transaction's 500 lines (`actor setup failed`, `actor transaction failed`)
carry no personal information: such a 500 is named by its SQLSTATE or Go
type and its route, never the error's text (NFR-PRV-007). The refusal
lines carry the client address and the identity FR-AUD-004 records, which
the request id now joins to the request line. `docs/runbooks/environment-release.md`,
Read the logs, holds the queries.

## Decision record index

| ADR | Title | Status |
|---|---|---|
| [0001](adr/0001-stack.md) | Platform stack: Azure, Go API, React PWA, PostgreSQL | Accepted |
| [0002](adr/0002-region-and-data-residency.md) | Azure region and POPIA data residency | Accepted |
| [0003](adr/0003-tenancy-model.md) | Tenancy model | Accepted |
| [0004](adr/0004-branching-strategy.md) | Branching: develop integrates, main mirrors production | Accepted |
| [0005](adr/0005-environments-and-hosting.md) | Environments: staging is production for the pilot | Superseded by ADR-0017 |
| [0006](adr/0006-role-depot-scoping-enforcement.md) | Where role and depot scoping is enforced | Accepted |
| [0007](adr/0007-unit-centric-fleet-model.md) | The unit-centric fleet model | Accepted |
| [0008](adr/0008-tyre-identity-and-display-codes.md) | Tyre identity and display codes | Accepted |
| [0009](adr/0009-client-platform-and-on-device-data.md) | Client platform and on-device data | Accepted |
| [0010](adr/0010-provenance-measured-vs-derived.md) | Provenance, measured versus derived values | Accepted |
| [0011](adr/0011-actor-context-and-authorisation.md) | How the actor is established and the role resolved | Accepted |
| [0012](adr/0012-api-error-envelope.md) | The API error envelope | Accepted |
| [0013](adr/0013-write-surface-contract.md) | The write-surface contract | Accepted |
| [0014](adr/0014-audit-mechanism.md) | How mutations are audited | Accepted |
| [0015](adr/0015-ui-substrate.md) | The web app is styled with tokens and plain CSS | Accepted |
| [0016](adr/0016-identity-provider-and-token-to-actor.md) | Identity provider and token-to-actor resolution | Accepted |
| [0017](adr/0017-staging-and-production-environments.md) | Staging holds no real data; production is a second environment | Accepted. Supersedes ADR-0005 |
| [0018](adr/0018-ticket-orchestration.md) | One run takes each ticket to its PR; a routine runs close-out | Accepted |
| [0019](adr/0019-web-calls-api-over-cors.md) | The web calls the API at its own origin, over CORS | Accepted |
| [0020](adr/0020-tread-design-system.md) | Tread is the design system for the whole web app | Accepted |
| [0021](adr/0021-governing-tread-definer-owner.md) | The governing-tread definer runs as the migrating role | Accepted |
| [0022](adr/0022-frontend-layers.md) | The web app has four layers: data, transform, domain and presentation | Accepted |
| [0023](adr/0023-review-loop-inside-the-run.md) | The lead runs the review and fix loop inside the run | Accepted |
| [0024](adr/0024-trip-writes-run-as-a-definer-rls-binds.md) | A guarded table is written by functions that run as a role row security binds | Accepted |
| [0025](adr/0025-scheduled-work-runs-as-a-container-apps-job.md) | Scheduled work runs as a Container Apps job under its own database role | Accepted |
| [0026](adr/0026-photos-move-through-the-api.md) | Photographs move through the API, never straight to blob storage | Accepted |
| [0027](adr/0027-exception-records-reconciled-from-the-rule-view.md) | Exception records are reconciled from the rule view by one pass | Accepted |
| [0028](adr/0028-every-deploy-migrates-through-a-container-apps-job.md) | Every deploy migrates its database first, through a Container Apps job | Accepted |
