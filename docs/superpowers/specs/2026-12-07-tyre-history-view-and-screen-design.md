# Design: one tyre's history, as a view, a read and a screen (TYRE-287)

Ticket TYRE-287, raised from TYRE-198 by the review sweep TYRE-143 and
unbundled from TYRE-320 by the pilot audit (U147, comment 13932, item A25).
The run queue launches it alone (`docs/implementation-order.md`, row 12).
Owner ruling U227 (comment 14283) put the two patterns of a retread on the
return event for this view to read. The owner's answers of 7 Dec 2026 are
under "The owner's answers".

**Requirements touched:**

- FR-TYR-015: each tyre shows a complete chronological history of every
  reading and lifecycle event that affected it. This ticket closes it.
- FR-RPT-030 (Tyre History): the same record as a report. This ticket builds
  the record and its screen; the report face, export and entry point are
  TYRE-320's (Non-goals, the owner's answer 4).
- FR-FIT-014, DR-011 and BR-INS-005: history is written once. This ticket
  reads it and writes nothing.
- FR-FIT-001, FR-FIT-007, FR-FIT-009 and FR-FIT-010: what a fit, a removal
  and a rotation record, and the distance run with its provenance label.
- FR-FIT-016 as amended (TYRE-240, U253): a back-dated movement carries its
  reason, and the history shows it.
- FR-FIT-012, FR-FIT-021 as amended (TYRE-102, U225, U227), FR-FIT-022,
  FR-TYR-008, FR-TYR-009, FR-TYR-018 and BR-VAL-004: a retread's dispatch and
  return, its cost, its casing valuation, the pattern it went out on and the
  one it came back on, and a rejected casing as the one source of a zero.
- FR-FIT-023 and FR-TYR-010: a sale with its proceeds, a scrap, a loss.
- FR-TYR-035, FR-TYR-040 and FR-TYR-042: receipt, and branding as a dated
  event.
- FR-INS-012 as amended (TYRE-325, U248): a voided inspection keeps its
  record and stays visible to management users, marked.
- FR-RPT-015, CR-011 and BR-INS-003: where a governing depth is shown in a
  detail view, the width-wise readings it came from are shown with it, and
  the governing value is the stored minimum.
- FR-RPT-016 and NFR-PRO-001 to 006: a figure carries its provenance label,
  and absent money is absent, never zero.
- FR-AUT-005a and NFR-SEC-006: money leaves the server only for a holder of
  `ViewValuation`.
- FR-AUT-007, FR-AUT-008 and FR-AUT-009: who manages the tyre register.
- FR-TYR-001, FR-TYR-003 and the brief's rule 10: the display code is not an
  identity, and history is never joined on it.
- Rules 1, 2, 3, 4 and 6 of CLAUDE.md.

**No SRS change is proposed.** FR-TYR-015 and FR-RPT-030 say what the record
holds and nothing here departs from either. Both are in the POC baseline
(Appendix H.1, the TYR and RPT rows as amended by the TYRE-439 and TYRE-289
errata).

## Intent

A fleet manager cannot see what has happened to one tyre. The register lists
tyres and their current state (`web/src/fleet/tyres/TyreList.tsx`), and the
unit screen lists a unit's fitments, but nothing reads a tyre's own record:
there is no tyre route beyond the list (`api/internal/httpapi/httpapi.go:135`
is `GET /tyres`; lines 154 to 159 are writes), and the register's code cell
is plain text (`TyreList.tsx:339-341`). The facts are all recorded already,
in `app.tyre_event`, `app.fitment`, `app.reading` and `app.retread_job`.
TYRE-102 already records both patterns of a retread for a screen that does
not exist yet (U227).

So this ticket gives a tyre one page: everything recorded about it, newest
first, opened from its code in the register. The record is assembled once,
in SQL, so TYRE-320's Tyre History report reads the same view and does not
build it again.

## The owner's answers (7 Dec 2026)

Put as four questions with a recommendation each; the owner took all four as
recommended.

1. **Who opens it, and from where.** The people who manage the register
   (`ManageAssets`: controller, depot manager, org admin), across the whole
   tenant, by clicking the tyre's code in the register. Money is hidden from
   anyone without `ViewValuation`.
2. **Layout.** One list, newest first, readings and lifecycle events
   together. Each entry names who recorded it, and a back-dated entry shows
   its reason.
3. **Voided inspections.** Their readings are shown, marked voided with the
   reason.
4. **The report half.** The report face, Excel export, print and the reports
   entry point stay with TYRE-320, which links to this screen. The definition
   of done's "reachable from FR-RPT-030's report entry point" is met by that
   link, not in this PR.

Two later answers came from review findings, each taken as recommended. U275:
a retread job is final once returned, held by a guard that refuses any change
to a returned job, so the return's entry keeps its figures. U276: the same
guard holds an open job to the columns its return writes.

Unopposed default, stated with the questions: the history shows only what was
recorded. A tyre with no receipt on record starts at its first fitment or
reading, and no "received" entry is invented for it.

## Goals

- One invoker view, `app.v_tyre_history`, gives one row per entry of a
  tyre's record, with a total order.
- `GET /api/tyres/{tyreID}/history` relays it, newest first, with the
  tyre's identity for the page heading.
- A screen at `/fleet/tyres/:tyreId/history` renders it, and each code in
  the register links to it.
- A suite section proves the record of a tyre with a retread and a rotation
  is complete and in order.

## Non-goals

- The report face (FR-RPT-003), XLSX export and print (FR-RPT-002), filters
  (FR-RPT-006), an as-at date (FR-RPT-004) and a reports area: TYRE-320.
- Links to the history from the unit screen, an inspection or an exception
  record. Those screens are open to `ViewFleet` and depot-scoped, and this
  read is not (the owner's answer 1).
- Links out of the history to a unit, an inspection or a photograph.
- Depot scope on this read. The register is deliberately tenant-wide and its
  scope is TYRE-76's question (`api/internal/httpapi/tyres.go:129-132`).
- Purchase price and cost per millimetre. Recording a cost writes no event
  (`db/migrations/000031_tyre_lifecycle_functions.up.sql:154`), so the
  history has no dated fact to show; the register shows the current figures.
- Wear rate, projected removal, current valuation or any figure worked out
  from the entries.
- Pagination, search or filtering of the entries.
- A writer for anything. No event type, table or column is added.
- Compensating events (FR-FIT-015, out of the POC), driver-reported changes
  (FR-FIT-025) and admin casing estimates per tyre: none has a writer today.
  When one arrives it adds its entry kind.
- Imported sheet history. An imported reading names a position, never a tyre
  (FR-IMP-009 as amended), so it cannot appear in one tyre's record.

## Anti-goals

- A history assembled anywhere but SQL. Go relays the view and the screen
  renders the relay; neither merges, sorts by its own rule or derives an
  entry (CLAUDE.md, Where logic belongs).
- A movement shown twice, or dropped. A rotation is stored as fitment rows
  and as an event, and reading both would double it.
- An invented entry: a "received" line for a tyre with no receipt event, or
  an outgoing pattern for a retread recorded before 000062.
- A zero where nothing was recorded. A missing casing value, cost, distance
  or tread is absent in the view, the JSON and the screen.
- Money reaching a client without `ViewValuation`, whatever the screen hides.
- A join on the display code. Every join is on the tyre's id.

## Constraints

- The view is `WITH (security_invoker = true)`, carries `tenant_id`, takes no
  grant of its own and is not materialised (`db/CLAUDE.md`, Adding a view and
  Adding a table; suite check 8b, `db/tests/004_tests.sql:357-377`, runs
  every `app` view against another tenant by that column).
- It is a new migration pair, 000071. It adds no table, function or grant
  unless Left to the builder says so, beside the guard the owner ordered
  (U275, U276): the trigger function `app.retread_job_returns_once()` and its
  trigger on `app.retread_job`. It also adds the unique index
  `casing_valuation_one_per_job`, so one casing valuation cites a job.
  Migrations 000068 to 000070 each ship a
  `db/tests/migration/0000NN_catalogue.sql`, which
  `scripts/provision-tenant.test.sh` uses to prove the down file restores the
  catalogue; 000071 follows them.
- Money columns are `numeric` in the view, are scanned as text in Go and
  leave as JSON strings (`api/CLAUDE.md`, Money).
- Instants are stored UTC and leave the API as UTC RFC 3339; the screen
  formats them through `web/src/time/tenantTime.ts` (rule 6).
- An instant is never compared as a session-zone date in the view
  (`docs/lessons.md`, 2026-09-03, "A calendar date is not an instant").
- The handler follows `api/CLAUDE.md`: `withActor`, `require(a, cap)`, every
  query on `tx`, no role-name test.
- The screen follows `web/CLAUDE.md` and ADR-0020, ADR-0022: Tanstack Query,
  a `*.data.ts` hook over an `src/api` fetcher, wire codes turned into words
  only in `src/domain/vocabulary.ts`, `formatMm`, `formatMoney`, a lazy
  manager page.

## Approaches

Three ways to assemble the record were considered.

**A. Fitment rows carry the movements, events carry the rest (chosen).**
A fit, a removal and a rotation are read from `app.fitment`. Every other
kind is read from `app.tyre_event`. The four movement event types (`FITTED`,
`REFITTED`, `REMOVED`, `ROTATED`) are not entries of their own; the entry
reads its reason from the event that cites its fitment.

- For: fitment rows exist for every fit, including the ones no event
  records. The pinned fixture plants its 27 fitments by raw insert
  (`db/seeds/gen_seed_fixture.py:393-401`), and the movement guard already
  reads fitments beside events for that reason
  (`db/migrations/000067_movement_day_and_reason_words.up.sql:80-82`).
  A rotation's own comment says the move "is recorded in the fitment rows,
  which is where 'which unit' has always lived" (000067:1078-1084).
- For: the unit, position, tread, odometer and distance are columns, so the
  view does not depend on an event payload whose shape changed between
  000033 and 000067.
- Against: a rotation has to be recognised as a pair of rows (below).

**B. Events are the spine, and a fitment with no event is added.** Rejected.
It needs an anti-join to find fitments no event cites, on a payload key
older events may not carry, and the unit and position of an old rotation
would come from a payload that did not record the vehicle before 000062.

**C. Assemble in Go from four queries.** Rejected by CLAUDE.md: the record is
a rule about tyres, TYRE-320 needs the same record, and the definition of
done asks for a view.

## The design

### 1. The view, `app.v_tyre_history`

One row per entry. Every row carries `tenant_id`, `tyre_id`, a stable
`entry_id` unique within the tyre, a `kind`, the two ordering instants
`occurred_at` and `recorded_at`, a `kind_rank` for entries that share both,
and `recorded_by_name`. The remaining columns are the facts of each kind,
NULL where the kind has none.

**Entry kinds and their sources.**

| Kind | Source | What the entry carries |
|---|---|---|
| `RECEIVED` | `tyre_event` type `RECEIVED` | the receiving depot's name and the receipt's invoice number, where the tyre has a `tyre_receipt` (`tyre.receipt_id`) |
| `BRANDED` | `tyre_event` type `BRANDED` | the code from the payload, and whether this is the marking on the sidewall (`"marked": true`) |
| `FITTED` | a `fitment` row whose opening is not a rotation | unit fleet number, position code, tread at fitment, odometer, mount orientation, back-date reason |
| `ROTATED` | a `fitment` row whose opening is a rotation | from unit and position (the row closed), to unit and position (the row opened), tread, back-date reason, and from the row closed its odometer and the distance of the stretch that ended with its provenance |
| `REMOVED` | a `fitment` row closed for any reason but a rotation | unit, position, tread at removal, removal reason, odometer, distance and its provenance, back-date reason |
| `RETURNED_TO_STOCK` | `tyre_event` type `RETURNED` with no `retread_job_id` in its payload | depot name, back-date reason |
| `SENT_FOR_RETREAD` | `tyre_event` type `SENT_FOR_RETREAD` | retreader depot name |
| `SENT_TO_BREAKDOWN_SUPPLIER` | `tyre_event` of that type | depot name |
| `RETREAD_RETURNED` | `tyre_event` type `RETURNED` with a `retread_job_id` | from the job: retreader, report reference, retread cost, post-retread tread, turnaround days; the casing value; the pattern it went out on and the one it came back on; the retread count |
| `SCRAPPED` | `tyre_event` type `SCRAPPED` | reason; for a rejected casing (a `retread_job_id` in the payload, naming a job whose casing was not accepted) the retreader, the report reference and the zero casing valuation |
| `SOLD` | `tyre_event` type `SOLD` | reason, proceeds |
| `LOST` | `tyre_event` type `LOST` | reason |
| `READING` | a `reading` row naming the tyre | unit, position, governing tread, the width-wise measurements in order with their anatomy, pressure and its temperature basis, damage flag and type, wear pattern, note, the inspection's id and state, for a voided inspection its reason, who voided it and when, and whether capture flagged the tyre as differing from the fitment record |

**Rules of the view.**

- **A rotation is a pair of fitment rows.** `app.rotate_tyres` closes the
  open fitment with `removal_reason = 'rotation'` and opens another for the
  same tyre at the same instant (000067:1022-1067). The opened row is the
  `ROTATED` entry and names the closed row as where it came from. The closed
  row gives no `REMOVED` entry. A fitment closed with the word `rotation`
  that has no fitment of the same tyre opened at that instant is a removal
  and shows as one, so nothing is dropped.
- **The event branch excludes four types and nothing else.** It leaves out
  `FITTED`, `REFITTED`, `REMOVED` and `ROTATED`, which the fitment branches
  tell. Any other type is an entry, so a type added to
  `tyre_event_type_in_vocabulary` later (000032:84-86) appears with its own
  type as its kind and is not silently missing. `INSPECTED` is in the
  vocabulary and has no writer; a row of it would show as its own kind.
- **`RETURNED` is two kinds.** A return from the retreader carries
  `retread_job_id` (000067:1539-1547); a return to stock carries only a depot
  (000067:1162-1166). The payload key decides.
- **Retread facts come from the job the event cites**, `app.retread_job` by
  the payload's `retread_job_id`. The casing value is the
  `app.casing_valuation` row that cites that job (000067:1535-1538, and
  1562-1563 for the zero of a rejection), never `tyre.casing_value`, which is
  a current figure.
- **The two patterns come from the event's payload**, `previous_pattern_id`
  and `pattern_id` (U227, 000062:863-867), resolved to pattern names. An
  event written before 000062 has neither: its returning pattern is the
  job's `new_pattern_id` and its outgoing pattern is absent.
- **A movement's reasons come from the event that cites its fitment**
  (`payload ->> 'fitment_id'`): the back-date reason is the event's `reason`
  for a fit (000067:501-509) and the payload's `backdate_reason` for a
  removal or a rotation (000067:658-665, 1087-1099). A fitment no event
  cites has none.
- **A reading belongs to the tyre its row names**, `reading.tyre_id`, the
  column valuation reads (`db/migrations/000050_*.up.sql:126`). The driver's
  eyes are the record of what was on the vehicle, so submit stores the tyre
  the phone named even when the fitment record has another at that position,
  and raises an FR-OFF-016 warning on the reading (000060:1170-1185). The
  entry carries a flag when its reading has that warning, so a reading at a
  position the tyre's own fitments do not explain says why. A reading that
  names no tyre is in no tyre's history.
- **A rotation keeps the distance of the stretch it ended.** The row a
  rotation closes holds `removed_odometer`, `distance_km` and
  `distance_source` (000067:1018-1039), and the `ROTATED` entry carries them,
  so every stretch's distance and its label are in the record (FR-FIT-009).
- **A reading's instant is its inspection's `submitted_at`**, and its
  recorded instant is `received_at`, the order valuation and the exception
  view already use (`db/migrations/000050_*.up.sql:130-132`).
- **A voided inspection's readings are in the view**, as
  `app.v_inspection_reading` keeps them (000065:75-77), with the void's
  reason, who and when read as `app.v_unit_inspection` reads them
  (000065:35-40).
- **The governing tread is the stored column** and the measurements are
  relayed in ordinal order; the view computes no minimum (rule 4).
- **Who recorded it** is the display name of the row's `created_by`:
  the event's for an event entry (the movement functions never set
  `actor_id`; `created_by` defaults to the bound actor, 000017:266-271), the
  fitment's `created_by` for a fit or a rotation and its `updated_by` for a
  removal, and the inspection's `user_id` for a reading. It is NULL where the
  row has none, as a raw-planted fitment does.
- **Names, not ids, for people, depots, units, positions and patterns.** The
  caller holds `ManageAssets`, so a depot name outside their depots is theirs
  to read (FR-AUT-023 binds actors without it).
- **Money is three numeric columns**: retread cost, casing value and
  proceeds. None sits inside a jsonb value.

**Order.** Oldest to newest is `occurred_at`, then `recorded_at`, then
`kind_rank`, then `entry_id`; the API reads the reverse. The order is total.
Real movements of a tyre never share an instant (`app.place_movement`,
000067:137-181), but a receipt and its branding share both stamps by design
(one transaction, `receive_tyres`), so `kind_rank` puts `RECEIVED` before
`BRANDED`, and a `ROTATED` or `FITTED` entry after a `REMOVED` at the same
instant. `entry_id` settles anything left and is deterministic.

### 2. The read, `GET /api/tyres/{tyreID}/history`

- Gate: `require(a, auth.ManageAssets)`, the register's own gate
  (`tyres.go:157`). No depot scope.
- A malformed id is 400 `bad_request` (`pathID`). A tyre the tenant does not
  hold is 404 `not_found` (ADR-0011): the handler reads the tyre first and
  refuses before reading the view, so an unknown tyre and a tyre with no
  entries differ.
- The response is the tyre's identity (id, display code, size, brand,
  pattern, state, new or retread, retread count), `moneyVisible`, and
  `entries`, the whole record newest first. `entries` is `[]` for a tyre
  with nothing recorded.
- Money: for a caller without `ViewValuation` the three money fields are
  read and set to `null` before the response is encoded, and `moneyVisible`
  is false, the analytics routes' convention (`api/CLAUDE.md`, Analytics
  reads), so the screen tells hidden from not recorded. Every role that holds `ManageAssets` holds
  `ViewValuation` today (`api/internal/auth/auth.go:76-78`); the projection
  is on the capability all the same.
- The whole record is one response, as a unit's fitment history is
  (`api/internal/httpapi/units.go:434-446`). FR-TYR-015 asks for the complete
  record, TYRE-320's export will need it whole, and a tyre read weekly for
  five years is a few hundred rows.
- The handler orders by the view's four keys and computes nothing.

### 3. The screen, `/fleet/tyres/:tyreId/history`

- Route: `AdminRoute capability="ManageAssets"`, loaded lazily, beside the
  register's (`web/src/routes.tsx:162-169`). Nothing is added to the
  navigation (ADR-0020, the navigation freeze).
- The register's code cell becomes a link to it (`TyreList.tsx:339-341`).
- Heading: the display code, with size, brand, pattern and state under it,
  and a link back to the register.
- Body: the `Timeline` component (`web/src/ui/Timeline.tsx`), one item per
  entry, newest first, as the owner approved:

```
T-0412 · 315/80R22.5 · Brand Pattern · In stock

12 Nov 2026  Returned from retread   Pattern A → Pattern B · casing R1,200 · cost R2,450 · 14.0 mm
             Recorded by N. Dlamini
29 Oct 2026  Sent for retread        Retreader X
28 Oct 2026  Removed                 HZN 123 pos 2L · 3.1 mm · 84,200 km (measured) · worn out
14 Oct 2026  Reading                 3.4 mm (3.4 / 3.9 / 4.1) · 820 kPa
02 Jun 2026  Rotated                 HZN 123 pos 1L → 2L
```

- `when` is the entry's day in the tenant's timezone. A back-dated movement
  is stamped at the start of its day (U253), so a time of day would mislead;
  the order within a day is the view's.
- Each item names who recorded it when the view has a name, and shows a
  back-date reason when there is one.
- A reading shows the governing depth with its measurements beside it
  (FR-RPT-015) and the pressure with its hot, cold or unknown basis. A
  reading of a voided inspection carries a "Voided" badge, the reason, who
  voided it and when. A reading capture flagged says the fitment record had
  another tyre at that position when it was submitted.
- A distance shows its provenance word, on a removal and on a rotation, and
  an unavailable distance says so (FR-FIT-009).
- Money renders through `formatMoney`: "Hidden" when `moneyVisible` is
  false, and nothing where the entry recorded none. A rejected casing's zero
  is shown as a rejection, with its zero.
- Entry kinds, removal reasons and provenance become words in
  `src/domain/vocabulary.ts`. A kind the vocabulary has no word for shows a
  plain fallback and never breaks the page.
- States: a skeleton while loading, an empty state for 404 ("No such tyre")
  and for a tyre with no entries, an error banner otherwise, as
  `web/src/dashboard/ExceptionRecord.tsx` does. A 404 is not retried.

### 4. Tests

- **Suite**, a new section 87 in `db/tests/004_tests.sql`, staged as BAC
  inside `BEGIN ... ROLLBACK` through the real functions, as section 78
  stages its retread job (`004_tests.sql:15958-15976`), with an `87z` check
  that nothing outlived the rollback:
  - a tyre taken through receipt, sidewall marking, fit, a reading, a
    rotation, removal, dispatch, an accepted retread return onto a new
    pattern, a refit, a reading in an inspection then voided, removal and a
    sale: every entry is present once, in order, with its facts (the
    definition of done's test);
  - the rotation is one `ROTATED` entry, with no `REMOVED` and no `FITTED`
    beside it, and it carries the closed row's distance and provenance;
  - a reading submitted for a tyre the fitment record does not have at that
    position is in the named tyre's history, flagged, and not in the other's;
  - the retread return names both patterns, the cost and the casing value;
  - a rejected casing gives a `SCRAPPED` entry with a zero valuation;
  - a fixture tyre, whose fitment has no event, shows its `FITTED` entry and
    its two readings;
  - the voided reading is present and marked;
  - the view is an invoker view carrying `tenant_id`, and another tenant
    reads none of the rows.
- **API**, table-driven against real Postgres: the gate (a technician and a
  driver are refused), 400, 404 for an unknown tyre and for another
  tenant's, the order, `[]` for a tyre with nothing recorded, and money
  absent with `moneyVisible` false for an actor without `ViewValuation`.
- **Web**, vitest: the entry-to-item mapping for each kind, the voided
  badge, hidden money, the fallback word, and the three page states.
- **E2E**: `web/e2e/fitments.spec.ts:56` already takes a Sandbox tyre through
  fit, rotate, remove, dispatch, retread and dispose. It gains a last step:
  open the tyre from the register and read the entries in order. Sandbox,
  never BAC.

## Lead's calls

Engineering questions settled without the owner, each with its source.

1. **Fitment rows tell the movements; events tell the rest** (Approaches, A).
   000067:80-82, 000067:1078-1084, `gen_seed_fixture.py:393-401`.
2. **A rotation is the pair: a row closed with `rotation` and a row opened
   for the same tyre at that instant.** 000067:1022-1067. `rotation` is
   written by the platform, not chosen by a user in a removal
   (000067:1024-1031), and the pairing guards the case all the same.
3. **The event branch excludes only the four movement types.** 000032:84-86.
4. **`RETURNED` splits on `retread_job_id`.** 000067:1162-1166, 1539-1547.
5. **Casing value from the valuation row citing the job.** 000067:1535-1538,
   1562-1563; FR-FIT-022.
6. **Patterns from the payload, the job's `new_pattern_id` for older
   events.** 000062:863-867.
7. **A reading orders by `submitted_at`, then `received_at`.**
   000050:130-132.
8. **Order keys `occurred_at`, `recorded_at`, `kind_rank`, `entry_id`.**
   `docs/lessons.md`, 2026-09-03 (two events can share both stamps);
   000067:137-181.
9. **Who recorded it is `created_by`, not `actor_id`.** 000017:266-271.
10. **Voided readings read as 000065 reads them.** 000065:35-40, 75-77.
11. **Money hidden as `null` with `moneyVisible`.** `api/CLAUDE.md`,
    Analytics reads; FR-AUT-005a.
12. **The register's gate and scope.** `tyres.go:129-132, 157`;
    `auth.go:76-78`.
13. **One unpaginated response.** `units.go:434-446`.
14. **The `Timeline` component, a day per entry.** `web/src/ui/Timeline.tsx`;
    U253 for the day.
15. **The route `/fleet/tyres/:tyreId/history`**, a stable address for
    TYRE-320's link, keyed by the tyre's id (the brief's rule 10).
    `web/src/routes.tsx:162-169`.
16. **No purchase price in the history.** 000031:154.
17. **No SRS change.** FR-TYR-015 and FR-RPT-030 as read from Confluence on
    7 Dec 2026 (Part 2 v10, Part 3 v31).
18. **A reading is filed under `reading.tyre_id`, flagged when capture raised
    FR-OFF-016 on it** (builder check). 000050:126, 000060:1170-1185. Filing
    it by the fitment open at the time would contradict valuation.
19. **A `ROTATED` entry carries the closed row's odometer, distance and
    provenance** (builder check). 000067:1018-1039; FR-FIT-009.

## Left to the builder

- The view's column names and types beyond those named here, and whether it
  is one statement or is built over helper views. A helper view is an
  invoker view carrying `tenant_id` too.
- The form of `entry_id` and the values of `kind_rank`, within the order
  section 1 fixes.
- Whether 000071 adds an index on `app.fitment (tenant_id, tyre_id)`. The
  table has none by tyre and TYRE-347 holds that question. Decide by
  `EXPLAIN` of the view for one tyre on the volume tenant (`make db-volume`),
  and say which way it went in the PR's Decisions.
- The JSON field names and the entry's shape (flat fields or a per-kind
  object), in camelCase with slices never null.
- The screen's file layout under `web/src/fleet/tyres/`, its CSS, its exact
  words and its tones, within ADR-0020 and `docs/comments.md`'s Prose rules.
- How the API test builds an actor that holds `ManageAssets` without
  `ViewValuation`.
- The words of each entry's detail line, so long as every fact section 1
  lists for the kind is on the screen.
