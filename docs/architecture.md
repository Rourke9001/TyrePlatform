# Architecture

A companion to the ADRs, not a substitute. This page says how the pieces fit;
the ADRs say why each was chosen and what it costs.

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
   │  app, manager dashboard  │   │  -tags devheader builds (U103)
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

The manager dashboard reads `GET /api/dashboard`, one composed call in one
transaction, and renders every figure as the wire sends it; the web leg of
the three-way agreement is `web/e2e/dashboard.spec.ts`.

The exception rules stay one view, `app.v_exception`. What a manager works
is a stored record per row of it (ADR-0027): `app.evaluate_exceptions()`
closes the records the view no longer holds, refreshes the ones it still
does and raises the new ones. The API runs that pass after each submit,
void, removal and rotation, in its own transaction with a 3-second bound,
and the daily job runs it for every fleet; a pass that fails or times out
is logged and leaves its records to the next. The list, the dashboard's
count and a record's page read the stored records, and the four moves
(acknowledge, assign, mark actioned, close) go through functions whose
guard trigger is the only judge of what a state allows (`TY030`,
`TY031`). A record's timeline is its audit log.

## Where logic lives, and why

**The database is not a persistence layer here. It is the domain model.**

Valuation, the exception rules, the governing-tread derivation and tenant
isolation are all implemented in PostgreSQL — as functions, views, constraints
and policies. This is a deliberate inversion of the usual layering, and it is
load-bearing for three reasons:

1. **The acceptance gate is cent-exactness.** FR-VAL-006 requires reproducing a
   2021 valuation to the cent. That is defensible when there is exactly one
   implementation of the arithmetic, in a language with a real decimal type,
   with a test suite pinned to fifteen worked examples. It stops being
   defensible the moment a second implementation exists in Go "for speed".
2. **Isolation must survive application bugs.** A leak is the one existential
   risk (R3). A policy in Postgres holds even if a handler forgets a
   `WHERE tenant_id = ?`. Application-layer isolation is one missing clause
   away from a breach.
3. **Immutability must survive future engineers.** Readings are append-only
   because `UPDATE` and `DELETE` are *revoked* from the app role. That is a
   property of the database, not a convention someone can quietly break.

So: **if it is a rule about tyres, it goes in SQL with a test in `db/tests/`.
If it is about HTTP, auth, or moving bytes, it goes in Go.**

## Actor context — the critical path

Every scoped request, without exception:

```go
// Transaction-local, so a pooled connection cannot carry one tenant's context
// into the next request: a session-scoped SET here is a cross-tenant data
// leak that will pass every test you write. set_config with is_local => true,
// not SET LOCAL: SET cannot take a bind parameter, and interpolating an id
// into SQL is forbidden on this path.
tx, err := pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
defer tx.Rollback(ctx)
_, err = tx.Exec(ctx,
    "SELECT set_config('app.tenant_id', $1, true)", key.TenantID)
// app.session_id and app.source_ip are bound in the same statement, each only
// when the key carries one: a session on a bearer request, an address when
// requireActor's client address parsed. A dev header request has an address
// and no session (TYRE-201).
// The tenant is the token's claim, a hint: the user is found by subject (the
// Entra oid) under RLS, so a wrong tenant finds no row (ADR-0016). A dev
// build finds the user by id instead.
err = tx.QueryRow(ctx,
    "SELECT id, display_name, role::text, active FROM app.app_user WHERE subject = $1",
    key.Subject).Scan(&userID, &name, &role, &active)
_, err = tx.Exec(ctx, "SELECT set_config('app.actor_id', $1, true)", userID)
// A tenant that is not ACTIVE is refused (FR-TEN-009). Role, active and depot
// scope come from app.app_user / app.v_actor_depot, never from the caller, so
// a stale token or a forged header cannot grant anything. A session's first
// use is recorded once (FR-AUD-004).
// ... all queries on tx ...
tx.Commit(ctx)
```

`api/internal/store` (`InActorTx`) is the real implementation; this sketch
exists so the shape is visible from the architecture page. `InTenantTx` binds
`app.tenant_id` alone, for work with no actor to resolve: the daily job
(`internal/job/daily.go`) and the after-event exception pass
(`httpapi/evaluate.go`). Every handler binds an actor through `InActorTx`.

`app.current_tenant_id()` and `app.current_actor_id()` both return NULL when
unset, and every policy compares with `=`. NULL matches nothing, so a request
that skips this step sees zero rows rather than everything. The actor lookup
fails closed the same way: an identity naming no visible, active
`app.app_user` row resolves nothing, and `withActor` turns that into a 403
indistinguishable from an ordinary refusal (ADR-0011). **The system fails
closed.**

## The Appendix J agreement

The Appendix J fixture produces exactly **19 exceptions, 11 urgent, 9 running
positions below the removal threshold**. The database computes them through
one view, `app.v_exception` (migration 000045, last redefined in 000077), judged at each unit's latest
inspection; `db/tests/004_tests.sql` §59 pins the numbers and §8 the
position sets. The pass `app.evaluate_exceptions()` (000068, ADR-0027)
stores a record for each of the view's rows, and the API relays those
stored records (`GET /api/exceptions`); §84 pins that the open records equal
the view's unresolved rows. The dashboard's e2e asserts the rendered counts
against them
(`web/e2e/dashboard.spec.ts`, in the `bac-readonly` project). The
capture app's leg never reads the view and, being online-first, never
will: it warns per vehicle at entry from its own independent
implementation of the same thresholds (`web/src/capture/warnings.ts`).
"Three tiers agree" means each checks the same pinned expectation
independently, so a change that moves one without the others is what
makes a drift visible.

## The refusal vocabulary (ADR-0012)

`httpapi.refusalForPgError` sorts every SQLSTATE `submitInspection` can see
into five groups: TY-prefixed codes (ADR-0012's own vocabulary, raised in
SQL where a rule is evaluated, forwarded verbatim because the message is
ours), the standard integrity violations (`23502`, `23503` and `23514` as
422; `23505` and `23P01` as 409 `conflict`, or the code `conflictCodes`
names for their constraint) and every data exception (class `22`, by its
prefix, such as `22P02`, `22003`, `22008` and a NUL's `22P05` and `22021`,
as 422), canned so a client mistake never reads as a 500 the outbox retries
forever (ADR-0009), a deadlock (`40P01`, below), and everything else
(defaults to 500, the honest answer for an invariant breach). Class 22 answers as a class because one
code can come from a caller's value or from arithmetic on stored data, so
no list of its codes stays complete (ADR-0012 as amended 8 Nov 2026, U189).
A class-22 refusal is logged at warn with its SQLSTATE and route, since it
may be a server fault, and without Postgres's message, which can echo the
caller's value (NFR-PRV-007). A blanket `23503` is safe across every write path because the
message is canned: a foreign-key violation means the request named
something that does not exist, and 422 with no schema object in it is the
honest answer wherever it is raised. `TY001`/`TY002` (DR-020 odometer plausibility) never reach the
map: both are trapped inside `app.submit_inspection`'s own exception block
and turned into an `app.inspection_warning` row. `TY010` (no tenant/actor
bound) is also absent, because that is a genuine invariant breach, not a
client mistake.

A deadlock (`40P01`) is canned as `concurrent_change`, 503: two writes met
each other's row locks in opposite orders, and the same request lands on a
retry. A 409 would be wrong, since the capture outbox parks a 409 for
good (ADR-0009).

`withActor` sorts one case out before any of that: a fault in one of
`store.InActorTx`'s own steps, before the handler's work runs, comes back as
a `store.ActorSetupError` and answers 500 whatever SQLSTATE it carries.
Those steps act on the verified identity, not on the request, and a 422
there would fail a held capture for good (TYRE-383, ADR-0009). Errors from
the handler's work and from the commit keep the mapping above.

The TY code ledger, migration by migration. It is a summary and nothing
checks it; each code's meaning of record is its entry in
`api/internal/httpapi/refusal_codes.json`, whose keys the tests hold to the
live schema (ADR-0012):

| TY code | Migration | What it refuses |
| --- | --- | --- |
| TY003 | 000023 | a duplicate submit inside the tenant's configured window (FR-INS-038) |
| TY004 | 000023 | a reading naming a position outside its vehicle's configuration |
| TY005 | 000023 | a payload shape `app.submit_inspection` can name directly (missing/empty arrays, out-of-range values) |
| TY006 | 000023 | a reading that submits `governing_tread_mm`, which is derived as the MIN and never accepted (CR-011) |
| TY007 | 000023 | an unrecognised or cross-tenant `vehicle_id` |
| TY008 | 000024 (widened 000028) | a configuration or unit-kind change on a unit with history; no route can reach it, so no `submitStatus` entry exists |
| TY009 | 000025 | `fitment_odometer_matches_unit_kind`, on every fitment write |
| TY011-013 | 000031, 000053, 000057, 000059, 000062 | the tyre lifecycle's refusals |
| TY014 | 000032, 000062 | a fitment write refused, or a retread return's pattern |
| TY015 | 000033 | the retread cap |
| TY016 | 000035 | a unit status transition refused |
| TY017 | 000037 | a rig write refused |
| TY018 | 000038 | an inspection task refused |
| TY019 | 000040 | an inspection write refused, including the void's own refusals |
| TY020 | 000040 (widened 000066) | a reading, measurement, warning or absent spare offered to a sealed inspection; no route can reach it, so no entry exists |
| TY021 | 000041 | the future-skew refusal |
| TY022 | 000044 (widened 000076) | a composition observation or a tyre report refused |
| TY023 | 000054 (widened 000069) | a threshold policy, configuration or target_pressure row edited, or dated before the transaction that writes it; no route can reach it, so no entry exists |
| TY024 | 000058 | a tenant's catalogue file refused; no route can reach it, so no entry exists |
| TY025 | 000058 | a platform catalogue seed refused; no route can reach it, so no entry exists |
| TY026 | 000059 | a receipt refused: a move its state does not allow, or a tyre's receipt changed |
| TY027 | 000059, 000062 | a consent record refused; no route can reach it, so no entry exists |
| TY028 | 000060 | a trip write refused: a start or an end, including a due inspection not done on a unit the trip would cover (U148) |
| TY029 | 000064 | a scoped submit that cites no inspection task, a task not in this fleet, or one on a unit it does not cover |
| TY030 | 000068 | an exception move refused: a move its state does not allow, a closed record changed, a close by hand with no note or no one bound, a system close whose reason does not hold, or the pass with no fleet bound |
| TY031 | 000068 | an exception assigned to someone who is not a controller, an org admin or a depot manager of the unit's depot, or not active |
| TY032 | 000070 | a photograph with no reading to attach to: none of the bound user's inspections matches its inspection, unit and position |
| TY033 | 000070 | a photograph's id already recorded on another reading, or already stored with bytes of another length |
| TY034 | 000070 | a photograph past the fleet's `photo_max_per_position` in force now |
| TY035 | 000070 | a photograph's record edited; no route can reach it, so no entry exists |
| TY036 | 000071 | a retread job changed after its return, an open job's dispatch changed, or a return written without its return event, tyre move or casing valuation; no route can reach it, so no entry exists |
| TY037 | 000079 | a manual odometer reading refused: no such unit, no odometer, a day before the horizon or after today, a day already holding a reading, or a clash with the reading before or after it |
| TY038 | 000079 | a sheet import refused: no fleet bound, or a commit of a file with problems; no route can reach it, so no entry exists |
| TY039 | 000079 | a fleet's history horizon changed once history is imported behind it, from any role; no route can reach it, so no entry exists |

`httpapi.unitSource` is the one place a fleet handler chooses its relation
for a unit, by `auth.Actor.Scope` and never by role name (ADR-0006). Every
caller composes it, most through `unitInScope`, `checkUnitInScope` or
`lockUnitInScope` (`units.go`); `rg unitSource api/internal/httpapi` lists
the callers. A write or read that reaches a unit through another row (a
nomination through its task, a trip through its motive, a composition
report or a void through its inspection) is judged by that unit, and the
rig register shows a rig when any of its units is in scope (U149;
FR-AUT-008, TYRE-162, TYRE-226, TYRE-326, TYRE-325, TYRE-286, TYRE-322).

`patchUnit`'s UPDATE always runs, even naming no column, because it is
doing two further jobs beyond the edit itself. It is the existence check,
where RLS is what makes "no such unit" and "another tenant's unit" the same
404 (ADR-0011), and its row lock is what serialises two concurrent tag
replacements on one unit, which a bare SELECT in its place would not. A
tags-only edit therefore still touches the vehicle row, and writes no
vehicle audit entry for it: `app.audit_row_change` returns early when an
UPDATE leaves the row identical, so nothing is logged that claims a column
moved when none did. `replaceUnitTags` writes only the difference, so the
edit files one `vehicle_tag_map` entry under the unit for each tag it adds
or removes, and an unchanged tag files none (ADR-0014, TYRE-98). The UPDATE's scope
predicate is `unitSource`'s (FR-AUT-008); the read-back is through
`app.vehicle` deliberately, because the write was authorised against the
row as it stood, so the editor reads back what they wrote.

## Rate limiting (NFR-SEC-007)

`httpapi.clientAddress` (`ratelimit.go`) resolves the per-address counter's key by reading
the `trustedProxyHops`-th trusted hop's own observation out of
`X-Forwarded-For`, never `RemoteAddr` directly. Each trusted L7 hop in front
of the process appends the address of the peer it received the request
from, so the Nth trusted hop's own observation sits N entries from the
right of the full forwarded chain, never at a fixed position a caller can
predict and prepend forged entries in front of. The chain is flattened
across every `X-Forwarded-For` header line, not read from the first line
alone: RFC 7230 treats repeated header lines as equivalent to one
comma-joined line, so a conformant hop may append its observation as a
separate line rather than extend the caller's.

Today's topology is one hop: Azure Container Apps' own ingress terminates
every connection and forwards over its internal hop, so `RemoteAddr` is
always the ingress's own address, never the caller's. Keying the counter on
`RemoteAddr` there would collapse every client into one bucket, turning the
limiter meant to stop a hostile client into a way for one to lock out every
driver. `infra/app.bicep`'s `TRUSTED_PROXY_HOPS` defaults to 1 for exactly
this hop; adding a second hop in front of it (a CDN, WAF or gateway) moves
the trusted observation one entry further from the right, which is what
raising the option tracks. If the flattened chain has fewer entries than
`trustedProxyHops`, the header does not match the topology the process was
told to expect, and `clientAddress` falls back to `RemoteAddr` rather than
trust anything closer to the caller than the Nth hop would be; the same
fallback covers a header absent or blank (local/dev, `httptest`).

The photograph upload (`PUT /api/inspections/{clientUUID}/photos/{photoUUID}`)
has its own account and address pair, 120 and 1,200 a minute, so a phone
draining its photographs never spends the submit's 60 (`ratelimit.go`,
TYRE-152).

## Capture and the network

The capture path is designed to a UX target of about three minutes per
vehicle (CLAUDE.md, The capture target). It is a target, not an acceptance
criterion.

Per ADR-0009 (client platform and on-device data): the client is
**online-first with a durable submit outbox**, not an offline-first sync
engine. Drivers have connectivity as the normal case; what the design protects
is the one in-progress inspection.

- Reads (vehicle lists, configuration) are fetched online; nothing replicates
  the register to the phone.
- Each held inspection is stamped with the driver who captured it and sends
  only under that driver's session (U104, ADR-0016). The session's tokens sit
  in `localStorage` for at most 24 hours (U102).
- The in-progress inspection is durably held on-device until the server
  acknowledges it — a submit outbox, with an explicit "Sync now" and a
  stale-queue warning, never a background-sync dependency (iOS Safari has no
  Background Sync API and evicts storage aggressively).
- Each inspection carries a client-generated `client_uuid`, unique per tenant
  in the schema, so submission is idempotent: replaying an outbox entry is a
  no-op and an uncertain network is safe.
- Photographs queue apart from readings, so a slow upload never holds up a
  completed inspection (TYRE-152). Each is compressed on the phone and held
  in the `photos` table with its draft; the outbox's acknowledgement of the
  inspection releases them, and they send one at a time, after the
  inspection, on the outbox's own triggers and under the same driver stamp
  (`web/src/capture/photoQueue.ts`). The API records each in `app.photo`
  through `app.record_photo` and writes its bytes to Blob Storage, and a
  replay of a recorded one is answered 200 (ADR-0026).

`submitInspection` re-applies FR-AUT-005's narrowing on the write path, or
a driver could submit against any unit in the tenant, wider than the read
ever exposed. The rule is `app.actor_could_capture` (000060), judged over the
capture rather than at delivery (FR-OFF-015 as amended): every unit the
payload attributes must be one the actor could capture at some instant of
`app.capture_window`, the span from `started_at` to `submitted_at`, capped at
the tenant's `inspection_max_duration_hours`. A trip's driver captures
its truck and the trailers of its rig, and a nominee the unit they are
nominated for and, on a motive, its rig (`app.v_capture_span`). A superlink
payload legitimately carries readings against several `vehicle_id`s in one
submit: the motive unit plus each coupled trailer, so a completed sheet is
108 numeric entries, not 52 (`CLAUDE.md`, The capture target). Checking only
the top-level `vehicle_id` would let a driver on unit A's trip embed a
reading against unrelated unit B in the same tenant: `TY004` in
`app.submit_inspection` only confirms a position belongs to its own
vehicle's configuration, never that the actor may write to that vehicle. So
the check reads the top-level `vehicle_id`, every `readings[].vehicle_id`
and every `absent_spares[].vehicle_id` straight from the raw JSON rather
than a second Go-side model, and a `combination_id` must name a rig headed
by the payload's own unit. A `readings` or `absent_spares` key that is not
an array is left to `app.submit_inspection`, which refuses it by name. A
replay of the actor's own stored capture is answered as one whoever holds
the unit now (FR-OFF-011).

Since U143 a driver inspects a unit only when a task asks for it, so a
scoped actor's submit must also cite a task (`app.submit_cites_task`,
000064, TYRE-319). The task's unit must be one the submit covers: its own
unit, the units confirmed attached at Start, or any unit it attributes a
reading or an absent spare to (FR-INS-052 as amended). It must also be one
the actor could capture during the capture, since the confirmed list is
recorded unchecked. A reading on that unit is not needed, so a partial
walk-around passes. A task closed or cancelled after the capture began
still passes, and so does a replay. For a scoped actor the order on the
wire is the capability, the own-units check (`TY007`), the task check
(`TY029`), then `app.submit_inspection`'s own refusals. A tenant-wide actor
meets neither check.

The capture read, `GET /api/capture/vehicles/{id}`, judges at now through
`app.v_capture_vehicle`, as `/api/my/vehicles` does. A resumed draft sends
its own `startedAt`, and the read then admits a unit the actor could capture
over the window its submit will be judged on, so a trip that ended while the
draft sat on the phone does not strand it (U148). On that read, for any role,
the day figures count to the tenant day of one instant, `startedAt`, or now
if `startedAt` is later. They count from odometer readings dated on or before
that day and from non-voided sheets submitted by that instant (U187). The rig
it serves is the one open at that instant, and the capture app walks the units
the draft was resumed with when that rig is not the one the draft was started
on (U186). Its odometer figures are `app.capture_odometer`'s, from the rule
DR-020's trigger, the import and manual entry ask (`app.odometer_bounds`),
and its cohort is `app.v_cohort_wear_rate` (TYRE-509).

## Environments

| | |
|---|---|
| Local | docker-compose Postgres 16 on :5433. Same major version as production so RLS and `security_invoker` behave identically. |
| CI | GitHub Actions. Ephemeral Postgres service container. The verification suite is the gate. |
| Staging | Deploys from `develop` through CI's `deploy-staging` job, which calls `.github/workflows/deploy.yml` with `target` staging. The deploy migrates through `caj-migrate-staging` first (ADR-0028). The gate is `scripts/deploy-gate.sh` (ADR-0017). |
| Production | Deploys from `main` through CI's `deploy-prod` job, the same workflow with `target` prod, which migrates through `caj-migrate-prod` first (ADR-0028). `scripts/deploy-guard.sh` refuses a commit not on `develop` and an image staging did not pass (ADR-0017). It was brought up on 20 Oct 2026 (U141, `docs/runbooks/environment-release.md`, Production bring-up). |

Each environment runs `caj-daily-<env>`, a Container Apps job on the API's
image (`api job daily`), at 22:15 UTC. It connects as `app_job`, lists the
ACTIVE tenants through `app.active_tenant_ids()`, and runs each tenant's
daily steps in one transaction bound to that tenant. An alert on the
absence of its `daily_job_succeeded` line emails the owner (ADR-0025,
`docs/runbooks/environment-release.md`, The daily job).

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
moment its body has arrived, below the phone's 10-second deadline
(`boundRequests`, and `photoTxBound` for an upload), so a database that
stalls is a 500 and not a client that left, and a slow uplink is neither.
The bound is not a promise to answer before the phone gives up: a slow
body, the COMMIT's own two seconds and the after-event exception pass fall
outside it. A COMMIT still running at its two seconds is ended and answered
500, though it may have landed (`commitBound`). A passing `/healthz` or `/readyz` writes none.

The request id is generated by the API and never taken from the caller. It
rides in the context, `internal/reqlog`'s handler adds it to every line a
request writes, and the response returns it as `X-Request-Id`. A handler's
panic is recovered by middleware: it logs the value's type and stack, and
answers the envelope's 500 (ADR-0012).

Two rules email the owner (ADR-0025): the daily job's missing success line,
and any `ERROR` line from the API. The request line and the actor
transaction's 500 lines (`actor setup failed`, `actor transaction failed`)
carry no personal information: such a 500 is named by its SQLSTATE or Go
type and its route, never the error's text (NFR-PRV-007). The refusal
lines carry the client address and the identity FR-AUD-004 records, which
the request id now joins to the request line. `docs/runbooks/environment-release.md`, The API
error alert, holds the checks and the read.

## Decision record index

| ADR | Title | Status |
|---|---|---|
| [0001](adr/0001-stack.md) | Platform stack — Azure, Go API, React PWA, PostgreSQL | Proposed |
| [0002](adr/0002-region-and-data-residency.md) | Azure region and POPIA data residency | Accepted |
| [0003](adr/0003-tenancy-model.md) | Tenancy model: a tenant is a fleet; the marketplace is post-POC | Accepted |
| [0004](adr/0004-branching-strategy.md) | Branching — develop integrates, main mirrors production | Accepted |
| [0005](adr/0005-environments-and-hosting.md) | Environments — staging is production for the pilot | Superseded by 0017 |
| [0006](adr/0006-role-depot-scoping-enforcement.md) | Where role and depot scoping is enforced | Accepted |
| [0007](adr/0007-unit-centric-fleet-model.md) | Unit-centric fleet model | Accepted |
| [0008](adr/0008-tyre-identity-and-display-codes.md) | Tyre identity and display codes | Accepted |
| [0009](adr/0009-client-platform-and-on-device-data.md) | Client platform and on-device data | Accepted |
| [0010](adr/0010-provenance-measured-vs-derived.md) | Provenance — measured vs derived | Accepted |
| [0011](adr/0011-actor-context-and-authorisation.md) | How the actor is established and the role resolved | Accepted |
| [0012](adr/0012-api-error-envelope.md) | The API error envelope | Accepted |
| [0013](adr/0013-write-surface-contract.md) | The write-surface contract | Accepted |
| [0014](adr/0014-audit-mechanism.md) | How mutations are audited | Accepted |
| [0015](adr/0015-ui-substrate.md) | UI substrate: tokens, plain CSS, three Radix primitives, inline SVG charts | Accepted; superseded in part by 0020 (one Radix primitive left, `web/src/ui/legacy/Select.tsx`) |
| [0016](adr/0016-identity-provider-and-token-to-actor.md) | Identity provider and token-to-actor resolution | Accepted |
| [0017](adr/0017-staging-and-production-environments.md) | Staging holds no real data; production is a second environment | Accepted |
| [0018](adr/0018-ticket-orchestration.md) | One run takes each ticket to its PR; a routine runs close-out | Accepted; superseded in part by 0023; amended for subagents |
| [0019](adr/0019-web-calls-api-over-cors.md) | The web calls the API at its own origin, over CORS | Accepted |
| [0020](adr/0020-tread-design-system.md) | The Tread design system replaces the TYRE-238 kit | Accepted |
| [0021](adr/0021-governing-tread-definer-owner.md) | The governing-tread definer runs as the migrating role | Accepted |
| [0022](adr/0022-frontend-layers.md) | The web app is held to four layers: data, transform, domain, presentation | Accepted |
| [0023](adr/0023-review-loop-inside-the-run.md) | The lead runs the review and fix loop inside the run | Accepted |
| [0024](adr/0024-trip-writes-run-as-a-definer-rls-binds.md) | Trip and nomination writes run as a definer that row security binds | Accepted |
| [0025](adr/0025-scheduled-work-runs-as-a-container-apps-job.md) | Scheduled work runs as a Container Apps job under its own database role | Accepted |
| [0026](adr/0026-photos-move-through-the-api.md) | Photographs move through the API, never straight to blob storage | Accepted |
| [0027](adr/0027-exception-records-reconciled-from-the-rule-view.md) | Exception records are reconciled from the rule view by one pass | Accepted |
| [0028](adr/0028-every-deploy-migrates-through-a-container-apps-job.md) | Every deploy migrates its database first, through a Container Apps job | Accepted |
