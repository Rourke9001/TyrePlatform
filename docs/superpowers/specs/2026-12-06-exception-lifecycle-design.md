# Exception lifecycle (TYRE-243, slice 1), design

**Date:** 2026-12-06 · **Ticket:** TYRE-243, slice 1 of 3 (comment 13894,
U147 A24 and B33; run queue row 9) · **Authority:** SRS v1.4 §4.13
(FR-EXC-001, 002, 006 to 011, 015), §4.14 (FR-DSH-003), §4.18 (FR-AUD-001,
002), §5.1 and §5.3, Appendix C.3, Appendix H.1 to H.3, NFR-PRF-008,
FR-CFG-051, FR-AUT-003a, 007 to 009; POC Scope and Working Agreement v0.2
§5 and §11.2 (page 10780674); the B7 spec
(`2026-09-10-b7-analytics-dashboard-design.md`, U7, U14, U18, U20);
ADR-0006, ADR-0011, ADR-0012, ADR-0020, ADR-0025; owner ruling U264 (6 Dec
2026).

Slice 2 (notifications and email, comment 14302) and slice 3 (rule
administration and recipients) are later launches of the same key and are
not designed here.

## Intent

The survey that started this project listed eleven tyres below the fleet's
own threshold, and nothing made anyone act on the list. B7 rebuilt the list:
`app.v_exception` computes it and the dashboard counts it. It is still only a
list. Nobody can say "I have seen this", hand it to someone, record what was
arranged, or close it, and nothing remembers that it was ever raised once the
tyre is replaced.

This slice makes each exception a stored record with an owner and an end
(§4.13's description): raised when an inspection arrives and on the daily
job, one open record per rule and subject, worked by a manager through
acknowledge, assign, mark actioned and close, closed by the system when a
later event resolves it, with every change kept on a timeline. It is the
slice the pilot agreement's "critical exceptions actioned within 48 hours"
measure stands on (§11.2, U147 B33).

## What exists today

- `app.exception`, its state enum and the partial unique index that allows
  one open row per rule and subject already exist and have never been
  written: `000001_init.up.sql:50-51, 469-490`, re-keyed at
  `000029:44-47`. `resolving_event_id` can cite a tyre event only. One
  CHECK, `closure_is_explained`. No history table. No audit trigger.
- `app.exception_rule` holds nine seeded rules per tenant
  (`db/seeds/tenant_library.py:82-90`), with `enabled` and `severity`.
- `app.v_exception` (`000045:239-401`) is the one implementation of the
  rules. It judges each unit's latest inspection that is not voided, at the
  inspection's `submitted_at`, and computes `resolved_by_fitment`
  (`000045:394-398`). Its `lr` CTE is referenced by every rule branch.
- `app.submit_inspection` (`000060:815-1336`) is invoker and inserts
  readings one at a time in a loop (`:1155`), measurements after each.
- The fixture's inspections are loaded by raw inserts
  (`db/seeds/gen_seed_fixture.py:410-451`), not through submit.
- A fitment ends in two functions, each of which writes a tyre event:
  `app.remove_tyre` (`000067:634, 658`, type `REMOVED`) and
  `app.rotate_tyres` (`000067:1018, 1087`, type `ROTATED`).
- The daily job runs a list of steps per tenant in one transaction as
  `app_job`, with no actor bound (`api/internal/job/daily.go:16-29,
  104-131`). Its comment names this ticket's pass as the second step.
- `GET /api/exceptions` and the dashboard summary relay the view
  (`api/internal/httpapi/exceptions.go:65-140`, `dashboard.go:251-292`),
  gated on `ViewFleet` and narrowed by `unitScope`.
- `/exceptions` is a read-only table (`web/src/dashboard/Exceptions.tsx`).
- The audit trigger function `app.audit_row_change` (`000056:14-85`) writes
  `app.audit_log`, which is append-only (`000001:582-585`) and indexed by
  entity (`audit_by_entity`).

## Goals

1. Stored exception records are raised from `app.v_exception`, in the
   request that receives an inspection and on the daily job (FR-EXC-001,
   002), with exactly one open record per rule and subject and a persisting
   condition updating its record (FR-EXC-006).
2. A manager can acknowledge, assign, mark actioned and close a record
   (FR-EXC-007, 008), and a close by hand needs a note (FR-EXC-009).
3. The system closes a record when a later event resolves it and records
   which event (FR-EXC-010).
4. Every record shows its full timeline with actor and time (FR-EXC-011)
   and when its subject was last seen (FR-EXC-015).
5. The dashboard count and the list show open records (FR-DSH-003).
6. The Appendix J pins hold unchanged: 19 exceptions, 11 urgent, 9 running
   positions below the removal threshold.
7. The times the 48-hour measure needs are stored, and a runbook query
   reads the figure.

## Non-goals

- **Notifications, email, the provider ADR and Bicep** (FR-NOT-001 to 003,
  006; comment 14302): slice 2. An assignee is told nothing in this slice.
- **Rule administration and recipients** (FR-EXC-004, 005): slice 3.
- **Suppression, escalation and the time-to-close report** (FR-EXC-012 to
  014): Appendix H.2 defers them. `SUPPRESSED` stays in the enum and no
  move reaches it.
- **Stored records for rules the view does not emit.** FR-EXC-026, 027 and
  029 are in Appendix H.1 and are served as their own tiles and lists (B7
  U13, TYRE-285); FR-EXC-041 cannot occur under 000030. They get no
  lifecycle here. The ticket's definition of done raises records from
  `app.v_exception`, and that is the scope.
- **A screen for the 48-hour figure** (U264).
- **Faster evaluation on a large tenant.** The view's read path on months
  of history is TYRE-256's, parked `post-poc` (U88).
- **Changing `app.v_exception` or any rule.** 000045 is applied and stays
  as it is.

## Anti-goals

- An evaluation fault that refuses, delays past its bound or rolls back an
  inspection. Appendix H.3 criterion 3 is zero lost inspections.
- A second implementation of any rule predicate, in SQL, Go or TypeScript.
- A record that leaves the list with no trace of who or what closed it.
- A hand-closed record that comes back every night from the same
  inspection. That is the permanently red dashboard §4.13 warns against.
- A move made through the API that skips the rules below. A raw statement
  as the app role is held only as far as lead's call 18 says (owner, U266,
  6 Dec 2026).
- One tenant's pass reading or writing another tenant's records.

## Constraints

- Rule 1: every new view is `security_invoker`, every statement of the pass
  names the bound tenant in its text so a role that bypasses RLS still
  writes one tenant, and no new definer function is added.
- Rule 3: readings, fitments, tyre events and the audit log are read and
  appended to, never edited. The exception record is not history under rule
  3; it is edited in place, like `inspection_task`, and its history is the
  audit log.
- Rule 5: no threshold is typed anywhere. The pass reads the view's
  verdicts and never re-judges a figure.
- Rule 6: every stamp is `now()` in UTC; the web shows the tenant's time.
- Business rules in SQL with a suite section seen failing first; transport,
  capability and depot scope in Go (CLAUDE.md, Architecture).
- 000045 is on `develop`: the view is not re-created.
- The capture client's request deadline is 10 seconds
  (`web/src/api/deadline.ts:6`).

## Approaches

**A. One reconciling pass (chosen).** A single SQL function compares the
tenant's stored records with what the view says now and makes them agree:
it closes what is resolved, refreshes what persists and raises what is new.
The same call runs after an inspection is received, after a removal, a
rotation or a void, and as a daily job step. It is idempotent, so a missed
or failed call is repaired by the next one. The repo's precedent is
`app.generate_inspection_tasks`, the first daily step.

**B. A hook per event.** A `PERFORM` at the end of `app.submit_inspection`
and triggers on `tyre_event` and `inspection`. Rejected: the evaluation
would run inside the submit transaction, so a fault in it refuses an
inspection; adding one line means re-creating a 520-line function; each
hook is its own copy of when a record closes; and an edge that is missed is
never repaired.

**C. Keep the view as the list and store only what people add.** A table
of state, assignee and notes keyed by rule, subject and inspection, joined
to the view at read time. Rejected: a record would vanish with its view row
when the tyre is replaced, so there would be no closed record, no recorded
resolving event (FR-EXC-010), nothing for §5.3's retention of closed
exceptions, and no raised time for the 48-hour measure.

## Settled by the owner (U264, 6 Dec 2026)

1. An exception can be assigned to the people who can act on it:
   controllers, org admins, and depot managers of the unit's depot.
2. Mark actioned takes an optional note.
3. A Damage reported exception (FR-EXC-028) closes by itself only when the
   tyre comes off the position; a later inspection with no damage ticked
   does not close it.
4. The 48-hour figure gets no screen; a saved query in a runbook reads it.

Put to the owner with those questions and not objected to:

5. Controllers and org admins act across the tenant, depot managers on
   their own depots (agreement §5). Technicians see the list and cannot
   act.
6. Open means not closed: the dashboard count and the default list drop a
   record once it closes, and a filter shows closed ones.
7. A hand-closed record returns only when a newer inspection shows the
   condition again, as a new record.
8. A manager may mark actioned or close without acknowledging first.

## The design

One migration pair, the next number in sequence. The table is empty in
every environment, since nothing has ever written it; the migration asserts
that and fails rather than guess at a default for a row it did not expect.

### D1. The record

`app.exception` keeps its columns and gains:

| Column | Meaning |
|---|---|
| `vehicle_id`, `position_code`, `position_code_2`, `is_spare`, `axle_class`, `tyre_id` | Where the subject was when the record was raised, as the view gave it. Fixed for the record's life. `vehicle_id` is NOT NULL with a composite tenant FK. |
| `raised_inspection_id` | The inspection the record was raised from. Fixed. |
| `inspection_id`, `observed_at`, `measure_mm`, `measure_pct`, `threshold_mm`, `threshold_pct`, and the existing `detail` | The last inspection that showed the condition and what it showed. Refreshed while the condition persists (FR-EXC-006, 015). |
| `actioned_at`, `action_note` | Set by mark actioned. |
| `closed_by` | The actor bound when the record closed; NULL when the pass closed it with no actor. Stamped by the guard (D4), never taken from the caller. |
| `closed_because` | Why the record closed, one of five: by hand, the tyre left its position, a later inspection cleared it, the rule was disabled, the reporting inspection was voided. |
| `resolving_inspection_id` | The later inspection that cleared the condition, when that is what closed it. |

`severity` is the rule's severity when the record was raised and is never
rewritten (FR-CFG-051). `closure_is_explained` is replaced: a closed record
carries its `closed_because`, a close by hand carries a note that is not
blank, and a close by a clearing inspection carries that inspection. The
web words a system close from `closed_because`; the pass writes no note
text. Fleet number, unit label, depot, display code, rule name and
the assignee's name are joined at read time, never stored.

`app.exception_rule` gains one column that says what clears the rule's
records, seeded from `tenant_library.py` and set for existing rows by the
migration, which fails on a rule code it does not know:

| Value | Rules | A later inspection clears the record when |
|---|---|---|
| tread reading | FR-EXC-020, 021, 035, 036, 038 | it read the same tyre at the same position with a governing tread (both ends for 036) and the view raises nothing from it |
| pressure reading | FR-EXC-022, 023 | it read the same tyre at the same position with a pressure and the view raises nothing from it |
| any inspection | FR-EXC-039 | it is a newer inspection of the same motive unit and the view raises nothing from it |
| never | FR-EXC-028 | no inspection clears it (U264 item 3) |

### D2. The pass

`app.evaluate_exceptions() RETURNS integer`, invoker, for the bound tenant
only, returning the number of records it raised. It refuses with no tenant
bound. It takes a per-tenant transaction-level advisory lock first, so two
passes take turns, in a key space of its own, not the job's class 371.

A helper, `app.tyre_holds_position`, answers whether a tyre still holds an
open fitment at a unit and position code. It is the same test as the
view's `resolved_by_fitment`, which stays inline in the applied view; a
suite section pins that the two agree on every view row, on the fixture and
after a planted removal.

The pass does three things, in this order.

**Close.** For each open record of the tenant, the first case that fits:

| # | Case | Result |
|---|---|---|
| C1 | The record has a tyre and the tyre no longer holds its position | CLOSED because the tyre left. `resolving_event_id` = the latest `REMOVED` or `ROTATED` event that took this tyre off this unit and position, or NULL when there is none |
| C2 | The view raises the same rule and subject and the tyre still holds | stays open (see Refresh) |
| C3 | The rule is disabled | CLOSED because the rule was disabled |
| C4 | The record's last-seen inspection is voided | CLOSED because the inspection was voided |
| C5 | The unit's latest inspection is a different one and clears the record by the rule's column (D1) | CLOSED because an inspection cleared it, `resolving_inspection_id` = that inspection |
| C6 | Anything else | stays open, unchanged |

C1 can find no event: a fitment can be closed outside the movement
functions (`000032` leaves the app role that one `UPDATE`), and the pass
must not fail on it. The event is found by the fitment it ended, not by
its time: a removal can commit after a pass that began later, and a tyre
can have left another unit since (red team round 2).

In C5 and in D1's table, "the view raises nothing" means no row for this
record's rule and subject. A rule is its own exception (FR-EXC-006), so a
tyre that moves between two rules of one family is a close and a raise: a
record under FR-EXC-021 whose tyre wears to the removal threshold closes as
cleared, since it is no longer in that band, and a new CRITICAL record
under FR-EXC-020 is raised, unassigned; a FR-EXC-022 record whose pressure
recovers into FR-EXC-023's band closes the same way. The web says "no
longer under this rule at the inspection of", not "cleared", for that
reason.

C6 is where a damage record sits after a clean inspection, a pressure
record after an inspection with no pressure, and any record whose position
the latest inspection did not read.

**Refresh.** An open record the view still raises from a different
inspection than the record's last-seen one takes that inspection's figures
(D1's last-seen columns). An open record whose last-seen figures differ
from the view's at the same inspection is rewritten to the view's, so a
figure a raw statement forged lasts until the next pass (U266). The repair
reaches only a record the view still raises: one kept open under C6 has no
view row to repair from, and keeps a forged figure. A pass over
records that already match writes nothing. Its state, assignee and notes do
not change.

**Raise.** Each view row that is not `resolved_by_fitment` and has no open
record for its rule and subject becomes a new RAISED record, with one
exception: no record is raised while a record of the same rule and subject
exists that closed by hand or because the tyre left, and whose last-seen
inspection is the view row's inspection (U264 item 7), or while the tyre
has a removal or rotation recorded after that inspection, which covers a
removal no pass saw. A record closed for
any other reason never blocks a raise, so a rule enabled again, or a void
that brings an earlier sheet back as the latest, raises afresh. A tyre taken off
and refitted to the same position, a repaired one included, raises nothing
from the sheet that predates its removal; the next inspection judges it.

A pass over a tenant where nothing changed writes nothing, not even an
audit row.

### D3. When the pass runs

**After the event, in the same request.** Four handlers call it once their
own transaction has committed: inspection submit when it created the
inspection (`capture.go:435-482`), void (`inspections.go:57`), remove
(`fitments.go:259`) and rotate (`fitments.go:484`). One helper runs
`SELECT app.evaluate_exceptions()` in `store.InTenantTx`, so no actor is
bound and the audit log attributes the pass to the system. The helper is
bounded by a 3 second deadline, a named Go constant. A failure or a
timeout is logged at error level with the tenant id and the SQLSTATE or Go
type, never the error text (the job's rule, `api/CLAUDE.md`), and changes
nothing about the response the handler already owes: the inspection is
stored and answered 201 whatever the pass did.

This is the reading of "at the point of receipt" this slice takes
(FR-EXC-001, NFR-PRF-008): the same request, after the inspection is
durable. `api/CLAUDE.md` says no handler uses `InTenantTx`; the same
change amends that sentence to name this helper as the second caller, run
only after the handler's own actor transaction has passed its capability
check and committed.

A raw `app.submit_inspection` call outside the API raises nothing until the
next pass. That is by design and is said in the migration's header.

**Daily.** `DailySteps` gains a second entry, `evaluate_exceptions`. It is
the net for a pass that failed, timed out or was never called, and it is
all FR-EXC-002 needs in this slice, since no rule in the view is
time-based. Each step now runs inside a savepoint (pgx's nested `Begin`),
so a failed step no longer rolls back an earlier step's rows for that
tenant; the tenant is still logged as failed with the step's name and the
run still exits non-zero. Without this, a fault in the pass would stop a
tenant's inspection tasks from being generated.

### D4. The moves

| Move | From | Needs | Stamps |
|---|---|---|---|
| Acknowledge | RAISED | nothing | `acknowledged_at` |
| Mark actioned | RAISED, ACKNOWLEDGED | optional note | `actioned_at`, `action_note`; `acknowledged_at` too if it was empty |
| Close by hand | RAISED, ACKNOWLEDGED, ACTIONED | a note that is not blank, and a bound actor | `closed_at`, `closed_by`, `closed_because`, `resolution_note`; `acknowledged_at` too if it was empty |
| Close by the pass | any open state | D2's reason, with its event or inspection | `closed_at`, `closed_because` |
| Assign | any open state | an eligible user, or nobody (D5) | no state change |

CLOSED is final; a recurrence is a new record. No move reaches SUPPRESSED.

Four invoker functions carry the moves, with `p_` arguments
(`db/CLAUDE.md`, Adding a function): acknowledge, mark actioned, close and
assign. A guard trigger on the table holds the same rules for every role,
as `inspection_task_closes_once` does for tasks (`000060:297-380`): it
refuses a move the table above does not list, a blank close note and a
record born in any state but RAISED or with a lifecycle field already set,
and it stamps the times and `closed_by` itself. The app role's `UPDATE` on
the table narrows to the columns a move or a refresh writes; the identity
columns of D1 are outside the grant. `DELETE` is already revoked
(`000018:54-56`).

Each refusal is a new TY code registered in
`api/internal/httpapi/refusal_codes.json`, with a message a manager can
read.

### D5. Assignment

`app.exception_assignees(p_exception)` returns the users a record can be
assigned to: active users of the tenant who are CONTROLLER or ORG_ADMIN,
and DEPOT_MANAGERs who hold the unit's home depot in `app.user_depot`
(U264 item 1). The assign function accepts only a user that function
returns, or NULL to clear, so the picker and the check are one
implementation. Eligibility is judged when the assignment is made; a later
change of role or depot leaves the assignment standing.

### D6. The timeline

`app.exception` gets the standard `exception_audited` trigger
(`app.audit_row_change`), which FR-AUD-001 asks of every edited table
anyway. `app.v_exception_timeline` (`security_invoker`) reads
`app.audit_log` for the exception entity and returns one row per entry in
which the state or the assignee changed, the insert included: the time,
the actor (NULL reads as System), the state before and after, the assignee
before and after, the note that move carried, and the resolving event or
inspection on a close. A refresh changes neither state nor assignee and so
adds no timeline row.

### D7. Reads

`app.v_exception_record` (`security_invoker`) is the stored record joined
to its rule, unit, tyre and assignee, with `open` (not CLOSED, not
SUPPRESSED) and `urgent` (severity CRITICAL).

- `GET /api/exceptions` reads it. Same gate (`ViewFleet`), same
  `unitScope`, same severity, rule, vehicle and depot filters, same order.
  New: `state` = `open` (default), `closed` or `all`, and `assignee=me`.
  The filter that included replaced tyres goes, with the wire field for
  it: a replaced tyre's record is closed. Each row gains its id, state,
  raised time, assignee and the three stamps. `judgedAt` stays
  `SUBMITTED_AT`.
- `GET /api/exceptions/{id}`: one record, its timeline, how it closed, and
  the users it can be assigned to when the actor holds the new capability.
  404 outside the actor's tenant or depots.
- `GET /api/dashboard`: the exceptions summary counts open stored records
  under the same scope. The below-threshold tile (FR-DSH-004) reads the
  register as before.

### D8. Writes

A new capability, `ManageExceptions`, held by CONTROLLER, DEPOT_MANAGER
and ORG_ADMIN (`api/internal/auth/auth.go:68-74`; agreement §5).

`POST /api/exceptions/{id}/acknowledge`, `/action`, `/close` and
`/assignee`. Each follows the void handler's shape
(`inspections.go:29-94`): decode, `withActor`, `require`, lock the record
within the actor's scope (404 when it is not there), call the SQL
function, return the record as `GET` would. A refused move answers through
`refusal.go` with the SQL message.

### D9. Web

On the Tread design system (ADR-0020), in `web/CLAUDE.md`'s conventions.
The values below are illustrative.

```
Exceptions                                      19 open, as inspected
[Severity v] [Rule v] [Status: Open v] [ ] Assigned to me

Rule                     Severity  Unit   Pos  Measure       Last seen  Status        Assigned to
Below removal threshold  Critical  H-12   11   3.0 of 4.0mm  2 Dec      Raised        -
Pressure under           Warning   T-104  5    82% of 90%    2 Dec      Acknowledged  T. Mokoena
```

A row opens `/exceptions/:id`:

```
< Exceptions
Below removal threshold (FR-EXC-020)        Critical   Acknowledged
H-12, position 11, tyre SBX-0417
3.0 mm against 4.0 mm. Last seen 2 Dec 2026 09:14. Raised 1 Dec 2026 07:02.
Assigned to T. Mokoena  [Change]

[Mark actioned]  [Close]

Timeline
2 Dec 10:21  T. Mokoena  Assigned to T. Mokoena
2 Dec 10:20  T. Mokoena  Acknowledged
1 Dec 07:02  System      Raised from the inspection of 1 Dec 07:01
```

- The Status filter replaces "Include replaced". The count line counts
  what the filters show.
- Actions render only for a holder of `ManageExceptions` and only the
  moves the record's state allows. Close asks for its note; mark actioned
  offers one.
- A closed record says how it closed, worded from `closed_because`: by
  whom with their note, or by the system with the removal or rotation when
  one was recorded, the inspection after which the rule no longer fired
  (each linked), the rule being disabled or the inspection being voided.
- After any move or refusal the page reloads the record.
- The dashboard tile is unchanged in look and links to the list as today.

### D10. The fixture

`make db-reset` ends with the pass run for each seeded tenant, so the BAC
fixture holds its 19 open records and the API and e2e pins read them.
Sandbox Fleet has no readings and holds none.

### D11. Release

The migration raises nothing. In a deployed environment the records appear
at the first pass after the migrate: the first submit, removal, rotation
or void, or the daily job at 22:15 UTC. Until then the list and the count
read zero. `docs/runbooks/environment-release.md` gains a line for this
migration: starting the daily job once by hand after the migrate
(`az containerapp job start`, the command The daily job already gives)
closes the gap. It is optional.

### D12. The 48-hour figure

A new `docs/runbooks/pilot-measures.md` holds one query, run as the app
role with a tenant bound: for a window of the tenant's calendar days, the
count of CRITICAL records raised in the window and how many reached
`actioned_at` or `closed_at`, whichever came first, within a given number
of hours of `raised_at`. The window and the hours are the query's
parameters. A record the system closed counts as actioned at its close.
The runbook says that `raised_at` is when the platform raised the record,
not when the tyre crossed its threshold.

### D13. Documents that change with the code

- **ADR-0027**, written first: exception records are reconciled from the
  rule view by one idempotent pass, after the event and daily, outside the
  submit transaction; the audit log is the timeline. Approaches A to C
  above are its options.
- **CLAUDE.md**, Testing: the API relays the stored records raised from
  `app.v_exception`, and the suite pins that the open records equal the
  view's unresolved rows.
- **`db/CLAUDE.md`**: the exception record's column grant, its guard and
  the pass, beside the task paragraph.
- **`api/CLAUDE.md`**: the `InTenantTx` sentence (D3), the per-step
  savepoint and the second step.
- **`docs/architecture.md`**, where it describes exceptions.

## SRS changes this spec asks for

Each needs the owner's yes with the spec (U194). On a yes, the rows are
prepared in `docs/HANDOFF_srs_errata_TYRE-243_2026-12-06.md` for the
owner's Cowork agent and recorded as a comment on TYRE-243.

1. **FR-EXC-001:** evaluation happens in the request that receives the
   inspection, after the inspection is committed; a failed evaluation
   never refuses the inspection, and the daily pass repeats it.
2. **FR-EXC-007 and Appendix C.3:** a person may mark actioned, or close
   with a note, from any open state; the system may close from any open
   state; CLOSED is final and a recurrence is a new exception; a note on
   mark actioned is optional; SUPPRESSED is reached by nothing until
   FR-EXC-013 is built.
3. **FR-EXC-008:** who may act and who an exception can be assigned to
   (U264 items 1 and 5).
4. **FR-EXC-010, cross-reference FR-EXC-028:** the resolving events are
   the tyre leaving the position, and a later inspection that measured the
   same tyre at the same position with the rule no longer firing; Damage
   reported closes only when the tyre leaves or by hand; a voided
   reporting inspection and a disabled rule close the exception, with the
   reason recorded; a tyre found off its position with no removal or
   rotation on record closes it with the reason alone; an exception closed
   by hand or by the tyre leaving returns only on a newer inspection; a
   tyre that moves from one rule to another of the same family closes the
   first exception and raises the second.
5. **§5.1, the `exception` entity:** the attributes D1 adds.

## How we will know it worked

**SQL**, new suite sections, each seen failing before the migration:

1. After `make db-reset`, BAC's open records are 19, of which 11 are
   CRITICAL and 9 are FR-EXC-020, and their rule and subject pairs equal
   the view's unresolved rows. Sections 8 and 59 are untouched.
2. A second pass raises 0 and writes no audit row.
3. A second open record for one rule and subject is refused.
4. Every move in D4: the allowed ones with their stamps, the refused ones
   with their codes, by function and by a raw `UPDATE` as the app role; a
   record cannot be born closed; the identity columns cannot be updated.
5. Assignment: each eligible kind accepted; a depot manager of another
   depot, a technician, a driver, an inactive user and another tenant's
   user refused; NULL clears.
6. C1 on a removal and on a rotation, with the event recorded and
   `closed_by` NULL; on a fitment closed with no event, the record closes
   with no event and the pass does not fail; a tyre removed, returned to
   stock and refitted to the same position raises nothing until a newer
   inspection.
7. C5 for a tread rule and a pressure rule; a pressure record stays open
   after an inspection with no pressure; a record stays open when the
   latest inspection did not read its position; a FR-EXC-021 record whose
   tyre reaches the removal threshold closes and a FR-EXC-020 record is
   raised from the same inspection.
8. A damage record stays open after a clean inspection, closes on a
   removal, and is not raised again when the tyre is refitted.
9. Refresh: a persisting condition keeps one record, with the newer
   figures and its state and assignee unchanged.
10. A hand-closed record is not raised again from the same inspection and
    is raised as a new record from a newer one.
11. C4: a voided reporting inspection closes the record, or the record
    takes the earlier inspection's figures when that one shows the
    condition too.
12. C3, and the records raised again once the rule is enabled.
13. The timeline: one row each for raise, acknowledge, assign, action and
    close, with actor and time; a refresh adds none.
14. The helper and the view's `resolved_by_fitment` agree.
15. Isolation: with two tenants' data present, a pass bound to one writes
    nothing for the other; and in `005_privileged.sql`, the same under a
    role that bypasses RLS. Check 8b covers the two views. The column
    grant is pinned as section 51 pins inspection's.

**Go:** the list, the record and the dashboard read stored records with
the 19, 11 and 9 pins unchanged; each write refuses a technician and a
driver (403), another depot's record (404, on a read and on a write) and
another tenant's (404); a submit raises its records in the same request;
a pass that fails or times out leaves the 201 and the stored inspection;
remove, rotate and void each run the pass; the job runs both steps, and a
failing second step keeps the first step's rows.

**Web:** unit tests for the list, the record page and their view models;
`dashboard.spec.ts`'s pins unchanged; one Playwright chain on Sandbox
Fleet that acknowledges, assigns, marks actioned and closes a record with
a note and reads each on the timeline. `web-design-guidelines` runs over
the changed UI files.

**Measured, in the PR body:** the pass timed on the fixture and on
`make db-volume`. Over 1 second on the fixture stops the work for the
owner. The volume figure is recorded and not chased (TYRE-256).

`make check` green. No money path is touched, so Appendix E is the usual
gate and nothing more.

## Lead's calls

1. **One reconciling pass, not hooks.** Approaches, above. Precedent:
   `app.generate_inspection_tasks` as an idempotent daily step
   (`000060:1345`, `daily.go:26-29`).
2. **The pass runs after the commit, outside the submit transaction,
   bounded at 3 seconds.** A fault in it must not cost an inspection (H.3
   criterion 3), and the phone gives up at 10 seconds
   (`web/src/api/deadline.ts:6`). `capture.go:435-482` is where it
   attaches.
3. **The pass takes no vehicle argument.** `v_exception`'s `lr` CTE is
   referenced by every branch (`000045:240-375`), and PostgreSQL folds a
   WITH query into its parent only "if the parent query references the
   WITH query just once"
   (https://www.postgresql.org/docs/16/queries-with.html, 7.8.3), so a
   vehicle filter would not make the read cheaper. One whole-tenant
   reconcile is also simpler to reason about.
4. **Passes take turns per tenant** on a transaction-level advisory lock,
   which is "automatically released at the end of the transaction"
   (https://www.postgresql.org/docs/16/explicit-locking.html, 13.3.5), as
   the job already does (`daily.go:43-51`).
5. **The timeline is a view over the audit log, not a new table.** SRS
   §5.1 lists no history entity for exceptions and does list `audit_log`;
   the log is already append-only (`000001:582-585`), written by one
   trigger function (`000056:14-85`) and indexed by entity.
6. **A guard trigger and a column grant, not a definer function.** The
   precedent for a row edited in place through lawful moves is
   `inspection_task` (`000060:297-380`, `db/CLAUDE.md`, Append-only). The
   write list of ADR-0024 exists to revoke a raw `INSERT`; here a raw
   insert can only plant a RAISED record in the caller's own tenant.
7. **Severity is fixed when the record is raised** (FR-CFG-051).
8. **Each job step runs in a savepoint.** pgx: `Begin` on a `Tx` "can be
   used to implement pseudo nested transactions. These are internally
   implemented with savepoints" (https://pkg.go.dev/github.com/jackc/pgx/v5).
   `daily.go:99-100` states today's all-or-nothing behaviour.
9. **The after-event pass binds no actor** (`store.go:114`), so system
   closes read as System, and `api/CLAUDE.md` is amended to say so.
10. **What clears a rule's records is a column on the rule**, seeded from
    `tenant_library.py` (`db/CLAUDE.md`, Seeds), not a list of rule codes
    inside the pass.
11. **Acting on a record never acknowledged stamps `acknowledged_at`
    too**, so a later time-to-acknowledge report (FR-EXC-014) has no
    holes.
12. **No backfill in the migration** (D11). The first pass raises the
    records, and a one-off gap of hours before the pilot is cheaper than a
    data write inside a schema migration.
13. **ADR-0027** records calls 1, 2 and 5 (CLAUDE.md, Working with me).
14. **A record that closed because its tyre left blocks a raise from the
    same inspection, as a hand close does** (builder check, 6 Dec). The
    sheet predates the removal, and U264 item 3 makes removal the way a
    damage record closes, so a repaired and refitted tyre would otherwise
    return every night from a stale sheet. The cost is at most one
    inspection cycle, the staleness FR-FIT-024 already accepts.
15. **A move between two rules of one family is a close and a raise**
    (builder check, 6 Dec; FR-EXC-006 keys an exception by rule). A
    CRITICAL pressure record that recovers to the WARNING band therefore
    counts as actioned at its close in D12's figure, which is right: the
    critical condition ended.
16. **`closed_because` names the reason; the pass writes no note text**
    (builder check, 6 Dec), so the raise rule and the web read a code, and
    a close with no event on record (`000032`) still satisfies the CHECK.
17. **The unit screen keeps working over stored records** (planner and
    red team, 6 Dec). `fetchUnitCondition` failed on any row not from the
    unit's latest inspection (`web/src/api/inspections.ts:132-146`,
    TYRE-325), which a record last seen on an older sheet (C6) fails for
    good. It now compares no instants and never fails: it reads once more
    only when a record cites an inspection it does not know, and a record
    last seen earlier shows at its position
    (`web/src/fleet/unit/condition.view.ts:27-80`).
18. **What the guard holds against a raw statement as the app role, and
    what it does not** (red team round 1; reviews 0 and 1, findings F1,
    AOA-A, R1-1 and R1-2; owner, U266, 6 Dec 2026). The guard holds the
    checks it can make from the row and one cheap read: a close cites a
    reason; a rule that never clears is never closed as cleared; a cleared
    close cites the unit's latest standing sheet, later than the record's
    own, that read what the rule asks; a voided close needs the record's
    sheet to be voided; and the inspection a record cites moves only to
    the unit's latest standing sheet. It does not run the rule view, so a
    raw statement can still close a record as cleared while the latest
    sheet shows the condition: the next pass raises a new record, and the
    false close stays in the audit log with no actor. The last-seen
    figures are not guarded: the pass rewrites any that differ from the
    view's while the view raises the record (Refresh). Making the pass the one writer of these columns
    through a definer would close the class and needs its own ADR; it is
    on the run's design audit list. An earlier form of this call claimed
    the audit log names the actor of every raw write; with no actor bound
    it names none, which is how the pass itself writes (`evaluate.go`).

## Left to the builder

- Column, function, view and constraint names beyond those given, and the
  new column's type on `exception_rule`.
- The TY codes and their messages; whether a refused move is 409 or 422,
  by `refusal.go`'s existing table.
- The advisory lock's key.
- How `make db-reset` runs the pass for the seeded tenants (the generator
  or the Makefile).
- The response field names, in the style of `web/src/api/dashboard.ts`.
- How a test makes the pass fail or time out.
- The Playwright chain's way of getting an open record into Sandbox Fleet.
- Index choices for the list, measured, not guessed.

## Rejected

- **A tested SQL function for the 48-hour figure.** The owner chose a
  saved query (U264 item 4).
- **Evaluating before the response is written and then continuing in the
  handler after a flush.** It would take the wait off the phone, but
  middleware that wraps the response writer makes the flush uncertain.
- **Backfilling records in the migration.** Lead's call 12.
- **A dedicated `exception_event` table.** Lead's call 5: a second
  append-only table, its RLS, grants and proofs, for what the audit log
  already records.
- **Running the after-event pass with the handler's actor.** Every system
  close would read as closed by the driver or manager whose request
  happened to trigger it.
