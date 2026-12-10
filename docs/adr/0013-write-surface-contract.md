# ADR-0013: The write-surface contract

- **Status:** Accepted
- **Date:** 2026-08-28
- **Deciders:** Rourke Amiss
- **Related:** ADR-0003 (tenancy model) · ADR-0006 (role and depot scoping
  enforcement) · ADR-0009 (client platform — the durable submit outbox) ·
  ADR-0011 (actor context and authorisation) · ADR-0012 (the API error
  envelope) · FR-VEH-001..005, FR-VEH-007, FR-VEH-008 · FR-AUT-005,
  FR-AUT-009..011, FR-AUT-022 · DR-003 · DR-013 · NFR-SEC-006 ·
  NFR-PRV-004, NFR-PRV-006

## Context

`POST /api/inspections` is the only write the platform has, and it is a SQL
function, `app.submit_inspection`, not a plain insert: submitting an
inspection carries rules of its own — the duplicate window, the odometer
ceiling, the staleness checks — that live nowhere else in the schema. Four
more write surfaces are queued behind it: rig setup (TYRE-72/73/75), tyre
lifecycle (TYRE-48), configuration editing (TYRE-58), and tiered invites
(TYRE-83), which sits directly on top of whatever this one settles.
Nothing about the one write endpoint that exists generalises by itself, and
each of the queued surfaces will copy whatever shape is decided here rather
than re-deriving one. That is reason enough to fix the shape once, in
writing, before the first plain-insert endpoint exists rather than after
several of them have already disagreed.

This is also the first write surface where the write itself carries no rule.
Creating a user or a unit is governed entirely by constraints the schema
already has — `UNIQUE (tenant_id, fleet_number)` (DR-003),
`UNIQUE (tenant_id, email)` (D10), `platform_admin_has_no_tenant`
(FR-AUT-003a), `vehicle_driver_no_overlap` — so the one precedent in the
codebase, a SQL function expressing a business rule, does not fit. What
takes its place — how a constraint violation becomes a client-facing
refusal, what a Go handler may validate before a transaction opens, what an
admin form is allowed to render — is what this ADR decides.

The tenancy guarantee on a write is the `WITH CHECK` half of
`tenant_isolation`, never the handler. A handler that got the tenant wrong
is a bug the database refuses on the way in, not a bug that has to be caught
by reading Go.

## Options considered

### Option A — a SQL function per write, mirroring `app.submit_inspection`

Wrap each create in a function that expresses the constraints it needs, the
one precedent the codebase already has. Attractive because every write then
sits behind the same kind of seam, and a reviewer only has to learn one shape.

**Its real downside:** there is no rule for a function to express. Every rule
governing a user or a unit row is already a schema constraint —
`UNIQUE (tenant_id, fleet_number)`, `UNIQUE (tenant_id, email)`,
`platform_admin_has_no_tenant`, `vehicle_driver_no_overlap` — so a function
here would only restate them, becoming a second place for the rule to be
wrong. Decision 1 rejects it for that reason.

### Option B — a `TY0xx` code raised in SQL for every constraint

Give `fleet_number_taken`, `email_taken` and `assignment_overlaps` the same
shape as `TY003`: a trigger or function that detects the violation and
raises a named exception ahead of the constraint.

**Its real downside:** a unique or exclusion violation is detected by the
index itself, not by code positioned to check first and raise cleanly.
Pre-checking inside a trigger races the very index it duplicates; wrapping
every insert in an exception handler that exists solely to rename an error
gives the rule two implementations instead of one. Decision 2 translates the
constraint name in the transport layer instead — the rule stays in the
database in one place, and Go only names the refusal for a client.

## Decision

1. **A write with no rule of its own is a parameterised insert in Go.** A SQL
   function is written when there is a rule to express — the duplicate
   window, the odometer ceiling — never to wrap a constraint that already
   exists. Where a rule is genuinely missing from the schema, it is added to
   the schema, as migrations `000024`–`000026` did, never implemented in Go.

   *(Amended 2026-10-21 (the roles review): one exception, a refusal that
   turns on a named user's capability. See the amendment in Consequences
   below.)*

2. **`tenant_id` on any insert comes from `app.current_tenant_id()`, never
   from the request.** The insert statement calls the session-bound
   function directly rather than threading a tenant value through Go, so
   there is no application-held tenant id for a handler to get wrong.
   `WITH CHECK` on `tenant_isolation` still enforces whatever lands in the
   row — this decision removes the class of bug it would otherwise have to
   catch, it does not stand in for it.

3. **A constraint violation a client must branch on gets a stable wire
   code, translated from the constraint name in one map in `httpapi.go`.**
   ADR-0012's `refusalForPgError` already collapses `23505` to the generic
   `conflict`; this decision adds a narrower step ahead of that fallback —
   for the SQLSTATEs that carry a constraint name (`23505` unique, `23P01`
   exclusion), a small map turns `pgErr.ConstraintName` into a stable code.
   The name is translated, never forwarded onto the wire, so ADR-0012's
   disclosure guarantee is unchanged, and an unrecognised constraint still
   falls through to `conflict`, so the default stays safe. This extends
   ADR-0012 rather than amending it — the envelope, the `TY`-class rule and
   the integrity-class collapse are untouched.

   | Constraint | Wire code | Status |
   | --- | --- | --- |
   | `vehicle_tenant_id_fleet_number_key` | `fleet_number_taken` | 409 |
   | `app_user_tenant_email_key` | `email_taken` | 409 |
   | `vehicle_driver_no_overlap` | `assignment_overlaps` | 409 |

   *(Amended 2026-09-23 (TYRE-165) — see the amendment in Consequences below:
   the map has grown to eight rows.)*

   `23P01` is new to the map: nothing before this ADR's surfaces could raise
   it, since `vehicle_driver_no_overlap` is reachable only once an
   assignment endpoint exists. Migration 000027 replaced the original
   `UNIQUE (tenant_id, email)` constraint with the case-folded unique index
   `app_user_tenant_email_key`; the table names the live object, and the
   "Constraint" column holds a partial unique index's name wherever the
   rule is scoped rather than a plain table constraint's, since Postgres
   raises the same `23505` from either and `pgErr.ConstraintName` names
   both alike.

   Two consequences of this decision are stated here rather than left to be
   discovered:

   - **The translation map is shared with the submit path.** `refusalForPgError`
     serves every endpoint, so mapping `23P01` also changes what
     `POST /api/inspections` does with a future exclusion violation it can
     reach: 409 rather than 500. That is the outcome wanted — ADR-0009's
     outbox cannot survive a 500 — but it is a decision about the submit
     path made from an admin surface, so it is recorded as one rather than
     arriving as a side effect.
   - **These endpoints carry a body-size cap and no rate limit**, unlike
     `POST /api/inspections`, whose limiter exists because a driver's
     outbox can retry without a human present (NFR-SEC-007). An admin form
     has a human in front of it and sits behind `ManageUsers` or
     `ManageAssets`. A rate limiter was considered and rejected for that
     reason, not simply omitted.

4. **A Go-authored refusal message is renderable; a database-authored one is
   not, except the `TY` class.** ADR-0012 split messages by who wrote them,
   not by status code: a `TY0xx` message is ours and reaches the wire
   verbatim, a Postgres message is canned because it can name a table or a
   constraint. A shape-validation message written in Go falls on the same
   side of that line — it names a request field, never a schema object — so
   the rule generalises rather than gaining an exception. This is the one
   addition to ADR-0012's vocabulary, and the reason an admin form may show
   a validation message on the field it names.

5. **Request validation is shape only, in Go, before any transaction
   opens.** A missing required field, an id that does not parse, a role
   outside its enum, a string past a length cap are refused before a
   transaction opens — that is transport, not policy. It must never grow
   into a business rule: no fleet-number pattern is checked (FR-VEH-003
   requires accepting alphanumeric fleet numbers), and no threshold, band
   or rate appears in a Go validator, ever.

   Narrowed by TYRE-128 decision 7 (3 Sep 2026): an enum is not a shape Go
   holds a copy of. A value outside a database enum reaches the cast and
   returns 22P02, canned as `invalid_submission` (ADR-0012). Go refuses only
   what it can know without the schema — a missing field, an id that will not
   parse, a string past a length cap.

6. **`PLATFORM_ADMIN` is not creatable through a tenant surface**, refused
   explicitly by the handler rather than left to `platform_admin_has_no_tenant`.
   The constraint already makes the row impossible to write; letting the
   request reach the database and answering with a translated conflict
   would be an accident that happens to be safe, not a decision, and it
   would answer the wrong code — a rejected role is not a duplicate key.

7. **No write surface removes a row.** No `DELETE`, and no update that sets
   `active = false`. Leaving a company is `active = false` (D10) and belongs
   to the deactivation surface that follows this one; migration `000018`
   has already revoked `DELETE` from `app_rw` on the tables these decisions
   govern, so the database refuses a delete regardless. The point recorded
   here is that no endpoint should be built that tries.

8. **The axle-configuration library gets a read endpoint.**
   `GET /api/axle-configurations` is gated on `ManageAssets` — the
   capability that can act on the answer — and returns the tenant's active
   configurations, the source a vehicle-create form has nowhere else to
   populate a picker from. It is a plain select inside `withActor`;
   `app.axle_configuration` is RLS-scoped like every other table, and no new
   relation is composed. Authoring a configuration stays out of scope: D8
   reserves that for `ManageTemplates`, held by `ORG_ADMIN` alone (TYRE-84),
   and this endpoint only reads the library.

9. **A created row answers 201 with its own projection, not 202.**
   `POST /api/inspections` answers 202 because the outbox may still be
   holding the submission when the response is written. A create here is
   synchronous — it happened inside the transaction or it did not — so it
   answers 201 with the same JSON projection the corresponding list endpoint
   uses, and no `Location` header: the platform has no
   `GET /api/vehicles/{id}`, and a header pointing at a route that 404s is
   worse than no header at all.
   *(Amended 2026-09-23 (TYRE-180) and 2026-09-24 (TYRE-306):
   `POST /api/inspections` answers 201 or 200 and has never answered 202,
   `GET /api/vehicles/{id}` exists, and only three of the ten writes that
   answer 201 answer their list endpoint's projection; see the amendment in
   Consequences below.)*

10. **No idempotency key.** `client_uuid` exists on the capture path because
    a driver's outbox retries a submission with no human present
    (ADR-0009). An admin form has a human in front of it, and the unique
    constraints these writes already carry turn a resubmission into a clean
    409 rather than a duplicate row. Building an idempotency mechanism now
    would be for a retry loop that does not exist.

## Consequences

**Good:** every write surface queued behind this one — rig setup, tyre
lifecycle, configuration editing, tiered invites — inherits a shape instead
of inventing one: a parameterised insert unless a rule is genuinely missing
from the schema, `tenant_id` from the session never the request, a
translated constraint code a form can act on, and a Go-authored message a
form may render on the field it names. The axle-configuration read
establishes the same seam for a read endpoint that a future list view can
copy, and a created row's 201 projection lets a client hold what it just
wrote without a second round trip.

**Bad:** the constraint-name-to-wire-code map is a second place that must
change in step with the schema — rename `vehicle_tenant_id_fleet_number_key`
and forget the map, and the client silently falls back to the generic
`conflict`. An integration test per entry catches a missed rename on the
code failing, not on the constraint's name, which is the best this shape
does without generating the map from the catalogue. `PLATFORM_ADMIN`'s
rejection is now enforced in two places — the handler and
`platform_admin_has_no_tenant` — because the constraint alone would answer
the wrong code, not because either enforcement is redundant to drop. No
surface here removes a row, which stays a deliberate deferral a reader
could mistake for an oversight without this paragraph. The by-id unit
surface — GET/PATCH `/api/vehicles/{id}`, `POST /api/vehicles/{id}/status`
and its three sub-resource lists — narrows a `DEPOT_MANAGER`'s writes to
its own depot by composing `unitSource` (FR-AUT-008, TYRE-162);
`createVehicle` and this ADR's other admin write surfaces stay tenant-wide,
and the four unit-path writes that predated the decision compose it too
(TYRE-226, 7 Sep 2026); a depot-scoped creator must home the unit among their
own depots and may not move it afterwards (TYRE-222, 7 Sep 2026), leaving
only the dated transfer history, which is TYRE-228's.

**Revisit when:** TYRE-83 narrows the creatable-role list to `InviteDriver`
for `CONTROLLER` and `DEPOT_MANAGER`; migration 000042 (TYRE-172) added the
`unit_kind NOT NULL` constraint this ADR accepted as a gap, closing it; the
deactivation surface that decision 7
deliberately leaves unbuilt is scheduled (NFR-PRV-004 already governs the
retained data, 84 months then pseudonymised, so nothing gates it); a write
surface needs an update or a delete, which is the point decision 7 stops
covering; or a client needs to retry a write idempotently, which decision 10
assumes never happens because a human is always present at an admin form.

**Amended 2026-09-23 (TYRE-165):** decision 3's table named three
constraints at B4. The live `conflictCodes` map
(`api/internal/httpapi/refusal.go`) has grown to eight, five without a
matching edit here: `one_active_staff_number_per_tenant` (B4.5),
`one_active_display_code_per_tenant` (B5 slice 1),
`one_open_fitment_per_position` and `one_open_fitment_per_tyre` (B5 slice
2), and `composition_observation_once` (B6.4, migration 000044). The full
table, current as of this amendment:

| Constraint | Wire code | Status | Landed |
| --- | --- | --- | --- |
| `vehicle_tenant_id_fleet_number_key` | `fleet_number_taken` | 409 | this ADR (B4) |
| `app_user_tenant_email_key` | `email_taken` | 409 | this ADR (B4) |
| `vehicle_driver_no_overlap` | `assignment_overlaps` | 409 | this ADR (B4) |
| `one_active_staff_number_per_tenant` | `staff_number_taken` | 409 | B4.5 |
| `one_active_display_code_per_tenant` | `display_code_taken` | 409 | B5 slice 1 |
| `one_open_fitment_per_position` | `position_occupied` | 409 | B5 slice 2 |
| `one_open_fitment_per_tyre` | `tyre_already_fitted` | 409 | B5 slice 2 |
| `composition_observation_once` | `observation_resolved` | 409 | B6.4 (migration 000044) |

TYRE-326, 22 Oct 2026: `vehicle_driver_no_overlap` and its
`assignment_overlaps` are gone with the writes that could raise them
(000060). `trip_vehicle_no_overlap` and `trip_driver_no_overlap` answer
`trip_overlaps`, 409.

The map in `api/internal/httpapi/refusal.go` is the source of truth;
`TestConflictCodesNameLiveSchemaObjects` guards it against the schema, not
against either table above, so a future row still needs a matching edit
here.

**Amended 2026-09-23 (TYRE-180) and 2026-09-24 (TYRE-306):** decision 9
describes one kind of create, and three of its claims do not hold. Ten
writes answer 201 (`rg -n StatusCreated api --glob '!*_test.go'`). What a
body carries depends on what the handler does after the write, not on
whether the write is a plain insert or a SQL function:

- **Five answer the row they wrote.** `createVehicle`,
  `scheduleInspectionTask` and `createCombination` answer the projection
  their list endpoint uses. The last two call `app.create_inspection_task`
  and `app.create_combination` and read the row back, so a function-backed
  write can answer a projection too. `createUser` and `assignDriver` answer
  the row they wrote in a shape no list uses. There is no user list, and
  `GET /api/vehicles/{id}/drivers` answers the derived driver chain, not
  assignment rows.
- **Four answer their function's result.** Each tyre-lifecycle function
  returns something a row projection cannot carry: the display codes
  `app.receive_tyres` minted, the warnings `app.fit_tyre` raised on a fit
  that has already landed, one fitment per move from `app.rotate_tyres`,
  and the retread job `app.dispatch_tyre` opens on the retreader arm only.
  A client that needs the full row reads it again. The owner kept 201 on
  both dispatch arms (TYRE-143 decision 8): a client branches on
  `retreadJobId`, never on the status, and a status that varied with the
  arm would be a second signal for the same fact.
- **The inspection answers its id.** `POST /api/inspections` answers 201
  when `app.submit_inspection` wrote the inspection and 200 when its
  `client_uuid` matched one already written, which is the outbox's replay
  (FR-OFF-011, ADR-0009). It has never answered 202. The first submit
  handler (commit 3302420, 25 Aug 2026) wrote 201 and 200, and no commit
  under `api/` has written `http.StatusAccepted`.

| Endpoint | Handler | Body | Status |
| --- | --- | --- | --- |
| `POST /api/vehicles` | `createVehicle` | `fleetUnitJSON`, the list's row less its tyres-fitted figures | 201 |
| `POST /api/vehicles/{id}/inspection-tasks` | `scheduleInspectionTask` | `unitTaskJSON`, as `GET /api/vehicles/{id}/inspection-tasks` lists it | 201 |
| `POST /api/combinations` | `createCombination` | `combinationJSON`, as `GET /api/combinations` lists it | 201 |
| `POST /api/users` | `createUser` | `userJSON` | 201, or 200 on a reactivation (TYRE-95) |
| `POST /api/vehicles/{id}/drivers` | `assignDriver` | `assignmentJSON` | 201 |
| `POST /api/tyres` | `receiveTyres` | `{tyres: [{id, displayCode}]}` | 201 |
| `POST /api/vehicles/{id}/fitments` | `fitTyre` | `{fitmentId, warnings}` | 201 |
| `POST /api/vehicles/{id}/rotations` | `rotateTyres` | `{moves: [{tyreId, fitmentId}]}` | 201 |
| `POST /api/tyres/{id}/dispatch` | `dispatchTyre` | `{retreadJobId}` on the retreader arm, `{}` on the breakdown-supplier arm | 201 on both arms |
| `POST /api/inspections` | `submitInspection` | `{inspectionId}` | 201, or 200 on a replay |

TYRE-326, 22 Oct 2026: `POST /api/vehicles/{id}/drivers` (`assignDriver`) and
`GET /api/vehicles/{id}/drivers` are removed. `POST /api/trips`
(`startTrip`) answers the trip it started as `tripJSON`, 201;
`POST /api/trips/{id}/end` (`endTrip`) answers the ended trip, 200; and
`POST /api/inspection-tasks/{id}/nominations` (`nominateForTask`) answers
the task as `unitTaskJSON`, 201, as its unit's list shows it.

TYRE-286, 8 Dec 2026: `GET /api/vehicles` adds each unit's two
tyres-fitted figures to its row, so `createVehicle` answers that row less
them (`fleetUnitJSON`), not the list's own projection.

TYRE-100, 9 Dec 2026: `POST /api/tyres/{id}/transfer` (`transferTyre`) takes
`{toDepotId, occurredOn?, backdateReason?}` and answers 204 with no body, as
Return to stock does. The request names a day, not an instant
(`docs/superpowers/specs/2026-12-09-depot-transfer-and-depot-list-by-purpose-design.md`,
Lead's call 1).

TYRE-448, 10 Dec 2026: `POST /api/tyre-differences/{id}/dismiss`
(`dismissTyreDifference`) takes `{note}` and answers 204 with no body, as
the rig report's dismissal does.

No create sets a `Location` header, but not for decision 9's reason.
`GET /api/vehicles/{id}` has existed since TYRE-92 (2 Sep 2026). It is still
the only by-id read among the resources these ten writes create. Users,
tasks, rigs, assignments, tyres, fitments, retread jobs and inspections have
none. Every 201 body above carries the new id, except the breakdown-supplier
dispatch's `{}`, whose one new row is a tyre event with no read of its own.
Nothing in `web/` reads a response's `Location`, so a header would serve one
create out of ten and no reader.

**Amended 2026-10-21 (the roles review):** decision 1 sends a missing rule
to the schema. A rule that turns on whether a named user's role holds a
capability cannot go there, because the capability table exists only in
`api/internal/auth/auth.go` and role names stay out of SQL (ADR-0011). So
that one kind of rule is written in Go, inside the write's transaction,
through `auth.Holds`. It has one instance today: `refuseNonCapturer`
refuses an assignment or a task whose assignee cannot capture, for
`assignDriver` and `scheduleInspectionTask`, and `listUnitDrivers` leaves
those people off the list it offers. Any other missing rule still goes to
the schema. One writer is still open: `app.generate_inspection_tasks`
(000012) gives a due task to the unit's latest current assignment, with no
role test, so it can hand an OPEN task to a technician whose assignment row
exists. That is SQL and needs a migration, so it is TYRE-133's, the
generator's ticket.

## Constraints on later work

None of these are built by the surfaces this ADR governs. They are recorded
now because unpicking an assumption from code that already shipped costs
more than writing the assumption down first.

- **Tiered invites.** `ManageUsers` stays `ORG_ADMIN`'s alone here — nothing
  in this ADR grants it more narrowly. The invite surface that replaces
  plain user creation adds a finer capability, `InviteDriver`, held by
  `CONTROLLER` and `DEPOT_MANAGER`, so the two controller jobs can create a
  `DRIVER` without holding `ManageUsers`; `ORG_ADMIN` may still invite any
  role through the capability it already holds. The narrowing is a
  capability grant plus a handler rule, never a role-name branch, and there
  is no privilege-escalation path in either direction: neither `CONTROLLER`
  nor `DEPOT_MANAGER` can create or promote an admin.
- **The first `ORG_ADMIN` is a manual step.** A tenant's first `ORG_ADMIN`
  is created by a `PLATFORM_ADMIN` at provisioning, not through a
  self-service surface (FR-AUT-009). The owner *is* the `ORG_ADMIN`; there
  is no separate owner role. Nothing decided here bootstraps a tenant —
  provisioning stays a manual `PLATFORM_ADMIN` act until it has a surface of
  its own.
- **Rehire reactivates; it does not fail closed.** `UNIQUE (tenant_id,
  email)` means a rehire invite for a previously deactivated user collides
  with their own old row. That collision has to become a reactivation
  branch, not a dead end — the same shape as the staff-number rule in
  migration `000019`. This is why decision 3 names `email_taken` as its own
  code rather than leaving `23505` to fall through to the generic
  `conflict`: the branch that turns a collision into a reactivation needs to
  know which unique constraint it hit, and splitting a generic code apart
  later costs every client that already parsed it.
- **Login resolves the tenant before it resolves the user.**
  `app.tenant.subdomain` is `UNIQUE`, and login is scoped to it: the tenant
  resolves from the subdomain first, so the same email address in two
  tenants never collides and never has to. A global identity with a tenant
  picker is rejected because it discloses employment history across
  tenants; global email uniqueness is rejected because a driver may work
  for two customers, and nothing should prevent that at the schema level.
  No real login exists yet — the dev header resolver (ADR-0011) is all
  there is — so recording this now constrains the future auth build at
  zero rework cost.
- **Depot scoping on a write is split.** The by-id unit surface —
  GET/PATCH `/api/vehicles/{id}`, `POST /api/vehicles/{id}/status` and its
  three sub-resource lists — composes `unitSource` (FR-AUT-008, TYRE-162)
  to narrow a `DEPOT_MANAGER`'s writes to its own depot, the same view
  ADR-0006 defined for reads. `createVehicle` and the other admin write
  surfaces this ADR governs stay tenant-wide except for the home depot a
  depot-scoped creator may name (TYRE-222, below). The four unit-path
  writes that predated the decision — `fitTyre`, `rotateTyres`,
  `assignDriver`, `scheduleInspectionTask` — compose the same `unitSource`
  pre-check as of TYRE-226 (7 Sep 2026), so a write and a read now answer
  the same question about the same unit.

  **TYRE-222, decided 7 Sep 2026 (owner):** a transfer between depots is a
  tenant-scope act. `createVehicle` requires a `homeDepotId` from a
  depot-scoped creator and refuses one outside their own depots; `patchUnit`
  refuses a depot-scoped actor that names `homeDepotId` at all, including the
  empty string that clears it. A unit homed nowhere is therefore only ever
  made by a tenant-scoped actor, which matters because every depot predicate
  joins a NULL home out — such a unit is invisible to the depot managers who
  would otherwise be the ones to notice it. A dated `vehicle_depot` history
  row, so a transfer is recorded rather than overwritten, is TYRE-228.

## Accepted gaps

- **`vehicle.unit_kind` was required by the API, not by the schema — closed
  by 000042 (TYRE-172, 6 Sep 2026).** The cost this ADR predicted was paid:
  the kind-less `INSERT INTO app.vehicle` statements in
  `db/tests/004_tests.sql` and the Go fixtures each name a kind, and the two
  suite legs that depended on a NULL kind (33c, 36's backfill) assert the
  refusal instead.
- **The driver-assignment endpoint did not check that its assignee could
  capture: closed in Go on 21 Oct 2026 for the two endpoints and the driver
  list (the roles review), still open in the task generator.** This entry
  called the gap inert because every assignable role held
  `CaptureInspection`. `TECHNICIAN` never did and was always assignable, so
  a technician could be given a unit and a task, then be refused on opening
  it. `assignDriver` and `scheduleInspectionTask` now refuse an assignee
  whose role does not hold `CaptureInspection` (`refuseNonCapturer`), and
  `listUnitDrivers` does not offer one. The check lives in Go because the
  capability table does (ADR-0011). `app.generate_inspection_tasks` still
  assigns by assignment row alone (TYRE-133), and a reactivation keeps a
  user's rows whatever their new role (TYRE-377). No constraint says an
  `app.vehicle_driver` row's user must be a `DRIVER`: assigning a
  controller to a unit stays odd, not unsafe.
  TYRE-326, 22 Oct 2026: the assignment endpoint and `listUnitDrivers` are
  gone, and the generator names no assignee. `refuseNonCapturer` guards
  the trip start's driver, the nominee of a schedule and a nomination, and
  `listDrivers` offers only a role that holds `CaptureInspection`.
- **A raw app-role INSERT of a trip or a nomination could back-date it and
  skipped the rules only its function holds: closed by 000061 (TYRE-472,
  U202, 16 Nov 2026).** U152 and U153 had accepted it (TYRE-326, 22 and 26
  Oct 2026). No function could date one earlier than the start of the
  caller's transaction: `app.start_trip` and `app.nominate_for_task`
  stamp `now()`. But `app_rw` held INSERT on `app.trip` and
  `app.inspection_task_nomination`, and nothing bounded `started_at` or
  `nominated_at` below. A bound would have refused what
  000060's data step and the seed fixture write, both past instants, and
  the suite's back-dated plants, about 70 of them. The shape rules sat in
  the INSERT triggers instead, in each function's words and order:
  `trip_well_formed` took an active driver on a motive that is not retired
  (TY028), and `nomination_well_formed` an open task and an active nominee
  (TY018). Each trigger also bounded its instants at now, in words of its
  own. A raw trip INSERT also skipped `app.start_trip`'s U148 gate and its
  race check, and a raw nomination skipped `app.nominate_for_task`'s
  covered-unit rule and its lost-race refusal; U153 (TYRE-326 comment
  14079, 26 Oct 2026) ruled that U152's gap covered these function-level
  rules. A rig takes a dated start by design (U8 of the rig setup), so the
  trip was not the only history a caller could date. `app_rw` now holds
  neither INSERT, so every trip and nomination comes from its function,
  dated `now()` and judged by all its rules, and `trip_well_formed` and
  `nomination_well_formed` are gone (ADR-0024). `now()` is the start of
  the caller's transaction, so the app role dates a start, an end or a
  nomination no earlier than that, and a caller that holds its
  transaction open dates it before the call. The owner accepted that
  window (U218, 16 Nov 2026, `db/CLAUDE.md`, Append-only).
