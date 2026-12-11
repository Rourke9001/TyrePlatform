# Odometer history import, manual odometer entry, and the history horizon lock

Date: 2026-12-11. Ticket: TYRE-322 (Story, High; run queue row 20,
`docs/implementation-order.md`). Requirements: FR-IMP-004 to FR-IMP-008,
FR-IMP-014 and FR-IMP-015 (SRS 4.16, Part 3 v34), as amended by the errata
rows "FR-IMP-014; §5.1 vehicle_odometer_reading" and "Appendix H.1: IMP row;
Appendix H.2; Appendix F.3: M6" (TYRE-322, 21 Oct 2026), "FR-IMP-009" and
"FR-TEN-021" (TYRE-430, 21 Oct 2026), and the U293 row this ticket adds
(`docs/HANDOFF_srs_errata_TYRE-322_2026-12-11.md`); DR-009, DR-018, DR-020
(Part 4 v12); BR-INS-002, BR-FIT-004; FR-INS-020, FR-INS-032, FR-TEN-021
(Part 2 v10); CLAUDE.md rules 1, 3, 5 and 6. Rulings: U147 items B28 and B29
(TYRE-322 c13988), TYRE-430 c13795 (the horizon guard), the owner's answers of
11 Dec 2026, U293 (TYRE-322 c14610) and U294, recorded below. Status:
approved by the owner on 11 Dec 2026 (U294).

## Intent

The platform has one odometer history per unit, `app.vehicle_odometer_reading`,
and today only a submitted inspection writes to it. Capture pre-fills and
checks the driver's odometer from that history (FR-INS-020, FR-INS-032;
`api/internal/httpapi/capture.go:205-240`), so a unit with a thin history gets
a weak pre-fill and a weak check. This change gives the history two more ways
in:

1. **An import the tech team runs for a tenant**, reading the odometer from
   the tenant's keyed inspection sheets, for readings dated before the tenant
   went live (FR-IMP-014 as amended, U293).
2. **A manual entry on the unit screen**, for a fleet manager to record a
   reading taken outside an inspection (FR-IMP-015).

And it locks the history horizon, the date that separates imported history
from live capture, once anything has been imported behind it (FR-TEN-021 as
amended), because a horizon that moved afterwards would reclassify history.

The sheets carry far more than the odometer: the horse, its trailers, and
every position's treads and pressure. Those load as position-level history in
TYRE-453 (FR-IMP-009 as amended), which is blocked by this ticket, from the
same files, so the tenant keys each sheet once (U293). This ticket reads three
named columns of that file and builds the load's plumbing TYRE-453 reuses;
TYRE-453's spec sets the rest of the file (U294).

What it does not change: no figure on the dashboard. The km wear rate
(`app.v_tyre_wear_rate`) and distance coverage (`app.v_distance_coverage`,
000078) read each inspection's own odometer through
`app.v_tyre_reading_odometer` (`000009_wear_rate_and_removal_forecast.up.sql:13`),
not this history. The history feeds capture now, and cost per km after the
pilot (Appendix H.2).

## The owner's answers (11 Dec 2026)

Put as one batch of product questions, then one SRS change; the answers
verbatim are in the run's state file.

- **Rows on or after the horizon are refused** (answer 1a). The import is
  history only; after the horizon, readings come from inspections and manual
  entry.
- **The source is BAC's inspection sheets, not fuel records.** The owner: "we
  need fuel for nothing", and "Since the 21st of october BAC inspections
  sheets have been recoding odometer reading for us". Nothing here reads a
  fuel quantity.
- **One template, keyed once (U293).** Asked what an odometer-only import
  gives, the owner chose to have BAC key each sheet once into FR-IMP-009's
  per-position template, with this import reading the odometer from it and
  TYRE-453 the readings. The three-column template the 21 Oct erratum named is
  withdrawn. That is an SRS change; the prepared row is
  `docs/HANDOFF_srs_errata_TYRE-322_2026-12-11.md`, for the owner's SRS Cowork
  agent, and this ticket does not close while the SRS contradicts it.
- **This ticket reads three columns; TYRE-453 sets the rest (U294).** At spec
  approval the owner asked where a tyre's facing is recorded, since a tyre can
  be turned round in its position to even the tread. In live capture it is:
  treads are outer, centre and inner from the vehicle centreline (CHG-010),
  the fitment records which face is outboard, and a turn in place is a remove
  and a fit (`000039_rig_rotation.up.sql:765-766`). An imported reading names
  a position, never a tyre, and carries `orientation_known = false`
  (FR-IMP-009 as amended). Which tread order and facing BAC's sheets record,
  and the columns that carry them, are TYRE-453's spec to settle with the
  owner, so this ticket does not fix those columns.
- **A wrong reading the checks accept stays** (answer a at approval): no
  correction record in this ticket; a low-priority ticket is raised for one.
- **An Odometer panel on the unit screen** (answer 2a): the latest reading,
  where it came from, and a form to record a reading.
- **Build now** (answer 3a). The pilot's first load is a step after the merge,
  once BAC's sheets are keyed into the template.

## The change

### D1. The file

The file is the tenant's keyed inspection sheets: one CSV file per load,
UTF-8, comma separated, a header row, then one row per position per sheet. A
sheet that covers a horse and its trailers gives rows for every position on
each unit, each row naming its own unit. TYRE-453's spec sets the file's full
layout (U294). This ticket reads three columns, found by their header names,
and ignores every other column:

```
fleet_number,inspection_date,odometer_km,<TYRE-453's position columns>
BAC101,2026-10-21,412833,...
BAC101,2026-10-21,412833,...
BAC201,2026-10-21,,...
```

- `fleet_number`: the unit's fleet number exactly as the platform holds it.
- `inspection_date`: the sheet's date, `YYYY-MM-DD`. Any other form is a row
  error: `03/04/2026` reads as two different days depending on the locale,
  and a wrong day lands in a record nobody can edit (DR-018).
- `odometer_km`: the odometer the sheet records, whole kilometres, digits
  only (DR-009), on the rows of the unit it was read from. Blank where the
  sheet records none. On a trailer's rows it is ignored, so a keyer who copies
  the horse's odometer onto every row of the sheet does no harm.

Until TYRE-453's spec sets the position columns, a file of these three
columns alone loads here, and the tenant keys its sheets' position readings
only once those columns are set, so no sheet is keyed twice.

Excel users save the sheet as "CSV UTF-8 (Comma delimited)" with the date
column formatted `yyyy-mm-dd`. There is no XLSX reader: the errata name a CSV
template, and a spreadsheet's date and number cells are where silent
reformatting happens. A byte-order mark at the start of the file is ignored,
as `app.catalogue_file_parse` does (000058). Quoted fields follow RFC 4180, so
a later column holding a comma cannot shift the three read here.

### D2. Validation, every error before any write

The whole file is checked before anything is written (FR-IMP-004), and each
problem is reported with its line number, its column and a plain sentence. A
file with any error writes nothing. The checks:

1. The header names `fleet_number`, `inspection_date` and `odometer_km`, each
   exactly once, in any position; other columns are ignored. A missing or
   repeated one is one file-level error and stops the row checks.
2. Every row's fleet number names a unit of the bound tenant. An unknown one is
   an error; the import never creates a unit (FR-IMP-008 does not apply: the
   only reference data the odometer reads is a unit, and vehicle import is
   TYRE-454's).
3. Every row's date is a real `YYYY-MM-DD` day and is before the tenant's
   `history_horizon` (answer 1a), a trailer's rows included, since the same
   rows feed TYRE-453. A tenant with no horizon set refuses the whole file: it
   has not been activated (`docs/runbooks/provision-a-tenant.md` sets the
   horizon at activation).
4. **One reading per unit and date.** The rows of one unit and one date give
   at most one odometer reading. Only a unit that has an odometer gives one:
   its `unit_kind` is set and is not `TRAILER`, the same rule as
   `app.require_odometer_where_unit_has_one` (000025) and the unit screen's
   `hasOdometer` (`api/internal/httpapi/units.go:189`); BR-FIT-004,
   FR-INS-064; hubodometers (OI-31) are not modelled. On those rows, a
   non-blank `odometer_km` must be whole digits, and every non-blank value in
   the group must be the same; rows that differ are each an error, since two
   km for one unit and day is a keying mistake. A group whose odometers are
   all blank gives no reading and is no error.
5. **Already on record.** A reading whose unit and day already hold a reading
   on the history, from any source, with the same km is reported as already
   on record and not written, so loading the same file twice writes nothing
   new. With a different km it is an error on each of the group's rows.
   (FR-IMP-014's de-duplication on vehicle and date.)
6. **Order and plausibility** (DR-020, BR-INS-002). Each unit's readings from
   the file are merged by date with its existing history. The reading before
   one is the highest km on the latest earlier day; the reading after it is
   the lowest km on the earliest later day. A day can hold one reading per
   source, and the trigger takes either of a tied day's readings with no
   tiebreak (`capture.go:225-228` notes it), so the pre-check takes the
   stricter of them and its answer does not depend on row order. A reading
   whose km is below the reading before it, or above the reading after it, is
   an error, on its group's rows, naming that neighbour (its date, km, and
   whether it comes from the file or is already on record). A reading whose
   climb from the reading before it exceeds the tenant's
   `odometer_max_daily_km` times the days between them (at least one) is an
   error, the ceiling read through `app.config_for` at that reading's date
   exactly as `app.check_odometer_plausible` reads it
   (`000021_odometer_configurable_ceiling.up.sql:28`). The ceiling is tenant
   configuration (rule 5); with none configured the climb check stands down
   as the trigger's does.

The trigger `app.check_odometer_plausible` stays the backstop on every
insert, unchanged: changing it changes live inspection submit, which traps
its refusals (000076). The pre-check exists so the file reports every error
at once. It is at least as strict as the trigger: every reading it passes, the
trigger accepts. It refuses more than the trigger does (items 3 to 5, and a
tied neighbour day), and that is intended.

**Shared with TYRE-453.** TYRE-453 loads the same files "through TYRE-322's
validate, preview and commit pipeline". The parts it reuses are reading
columns by header name, the file as raw text into SQL, the error shape
(line, column, sentence, returned as rows, never raised one at a time), the
row checks every row shares (items 2 and 3), and the make target's dry run
and `COMMIT=1` plumbing. Build those so a second loader can call them; the
odometer checks stay odometer-specific. This import is the one writer of the
sheets' odometers; TYRE-453 writes position readings and no odometer reading
(U293).

FR-IMP-007 (duplicate active display codes) does not apply: the odometer
names no tyre.

### D3. The load: preview, then commit

`make import-odometer T=<tenant uuid> F=<file>` mirrors `make
provision-catalogue` (`Makefile:254-264`): psql as `app_login`, one
transaction (`-1`), `SET LOCAL app.tenant_id` through `set_config`, the
tenant's name printed first, the file read as raw text by `\copy` and parsed
in SQL so nothing outside the database reads a number.

- **Without `COMMIT=1` it is a dry run** (FR-IMP-005): it prints the errors,
  or, with none, a preview per unit (fleet number, readings to load,
  readings already on record, first and last date, first and last km), the
  rows that gave no reading (a trailer's, or a blank odometer) and the totals,
  and rolls back.
- **With `COMMIT=1`** it loads, in the same single transaction
  (FR-IMP-006), only when the file has no error; any error prints the list,
  writes nothing, and exits non-zero.

Every row written has `source = 'IMPORT'`, `imported = true` (the TYRE-322
erratum on FR-IMP-014) and `created_by` NULL, since the make target binds no
actor, as the catalogue load does (000058 header). Each row is its own
creation record under FR-AUD-001 as amended (TYRE-427); FR-IMP-013 is
deferred to H.2.

Every new routine runs with invoker rights and names its tenant in every read
and write, so the load stays in the bound tenant under RLS and under a role
that bypasses it (`db/CLAUDE.md`, Adding a function; rule 1). A fleet number
that exists only in another tenant is "unknown".

### D4. The history horizon lock

A trigger on `app.tenant` refuses any change to `history_horizon`, to
another date or to NULL, once the tenant holds an imported row
(`vehicle_odometer_reading.imported = true`), with its own SQLSTATE
(FR-TEN-021 as amended; TYRE-430 c13795, which asks for the guard in this
migration with a suite section). Setting the horizon at activation, and
correcting it before any import, still work. TYRE-453 widens the predicate to
its own imported rows. The trigger binds every role, including the owner
that runs the migration job.

### D5. Manual entry (FR-IMP-015)

**API.** `POST /api/vehicles/{vehicleID}/odometer-readings` with
`{ "readingDate": "YYYY-MM-DD", "odometerKm": <int> }`, gated by
`auth.ManageAssets`, the permission that fits, removes and rotates tyres on
the unit (`api/internal/httpapi/fitments.go:145`). It writes one row with
`source = 'MANUAL'` (the §5.1 source list), `imported = false` and the
actor in `created_by`, through a SQL function with D2's rules for a unit with
an odometer (item 4) and for order and plausibility (item 6):

- the unit must have an odometer;
- the day is no earlier than the horizon (when set) and no later than the
  tenant's today (rule 6, `app.tenant_today`);
- a reading on a day that already holds a reading for the unit, from any
  source, is refused, naming it ("this unit already has 412,833 km on
  21 Oct 2026, from an inspection"). The table's UNIQUE key allows one
  reading per source per day, so without this a manual reading could sit
  beside an inspection's on the same day with a different km, a tie the
  trigger resolves arbitrarily for every later reading;
- a reading that breaks the order or the daily ceiling is refused with the
  neighbour it clashes with (day, km, source), mapped to a refusal code the
  web turns into a plain sentence, with the neighbours chosen as D2 item 6
  chooses them. There is no override: the history cannot be edited once
  written (DR-018, DR-020 E2).

Manual entry has no dry run, and a typo above the true km that the ceiling
still allows (30 days at 1,600 km a day leaves 48,000 km of room) would make
every driver's true reading below it refused onto the inspection's warning
record (FR-INS-020 E2) until the unit's km caught up. So the form confirms
before it writes: it shows the previous reading and the km a day the new one
implies since it, and the manager confirms or corrects.

**The latest reading.** The unit read (`GET /api/vehicles/{vehicleID}`) gains
the unit's latest reading: km, day and source, or none. The latest is the
latest day, and on a shared day the higher km, as capture picks it
(`capture.go:214-215`).

**Web.** An Odometer panel in the unit detail, shown only when `hasOdometer`:
the latest reading in words ("412,833 km on 21 Oct 2026, from an inspection",
"imported", "entered by hand"), or "No reading yet", and a "Record a reading"
form with a date (default the tenant's today) and km. The km field uses
`readOdometer` (`web/src/fleet/unit/odometer.ts`). Only a user with
`ManageAssets` sees the form. A refusal shows in the form, naming the
clashing reading. The panel follows `web/CLAUDE.md`, The design system.

### D6. The runbook

`docs/runbooks/import-odometer-history.md`, shaped like
`provision-a-tenant-catalogue.md`: the template (D1), saving it from Excel,
the dry run, reading the errors, the commit, and running it against staging
and production the way that runbook runs the catalogue load. It tells the
tenant the file serves both loads, so a sheet is keyed once (U293), and that
TYRE-453's runbook adds the position columns.

## Checks

The suite (`db/tests/`) proves, as `app_login`:

1. A load under tenant A of a file naming tenant B's fleet number writes
   nothing to B and reports the row as unknown (rule 1).
2. Every D2 error is reported with its line and column, several in one file,
   and a file with any error writes nothing.
3. A clean file of several sheets (a horse and its trailers, several
   positions each) writes one `IMPORT` reading per horse and date,
   `imported = true`, `created_by` NULL, and none for a trailer whatever its
   `odometer_km` holds; loading it again writes nothing and reports every
   reading as already on record.
4. A reading interleaved between two existing readings is checked against
   both; the climb check uses the tenant's configured ceiling at the
   reading's date, and a second tenant with a different ceiling gets a
   different answer.
5. Every reading the pre-check passes, the trigger accepts, including next to
   a day holding two readings from different sources.
6. A horse's rows for one date with two different odometers are errors; a
   group with every odometer blank gives no reading and no error; a row on or
   after the horizon is an error, a trailer's included; a tenant with no
   horizon refuses the file; a missing or repeated column is one error; extra
   columns, in any order, change nothing.
7. The horizon lock: a change to `history_horizon` is refused once an
   imported row exists, by every role the suite has, and allowed before.
8. `UPDATE` and `DELETE` on `vehicle_odometer_reading` stay revoked from the
   app role (rule 3; the existing check holds).
9. The manual-entry function's rules (D5), each refused case and the happy
   path, and that it writes `MANUAL` with the actor.

Go tests cover the route's permission, body validation and refusal mapping;
web tests cover the panel (shown only with an odometer, the form only with
`ManageAssets`, the latest reading's words, a refusal's sentence). A make
target test, or the runbook's dry run against the seeded tenant, shows the
preview and the commit end to end.

## Non-goals

- No fuel quantities, and no XLSX reader.
- No vehicle or tyre import (TYRE-454). No position reading, tread order or
  facing from the sheets, and no position column named: TYRE-453 (U294).
- No in-app upload: the erratum makes the import a load the tech team runs.
- No change to the km wear rate, distance coverage or any dashboard figure.
- No override of a DR-020 refusal, and no edit or delete of a reading
  (rule 3). No compensating record for a wrong reading the rules accepted:
  that would change every reader of the history (capture, the trigger, the
  latest reading) and is a decision of its own.
- No change to `app.check_odometer_plausible`, including its tie on a day
  that holds two sources' readings, which live submit can still create.
- No trailer odometers or hubodometers (OI-31).
- No list of past readings on the unit screen (answer 2a).
- No audit entry per import (FR-IMP-013 is deferred to H.2).

## Release

One migration pair, taken by the migration job like any other (U280). The
owner owes the U293 SRS row, pasted by the SRS Cowork agent from
`docs/HANDOFF_srs_errata_TYRE-322_2026-12-11.md`; the ticket does not close
before it. After the merge the owner owes BAC's first load: BAC keys its sheets
into the file (D1; the position columns once TYRE-453's spec sets them), and
the tech team runs the runbook's dry run, then the commit, against production
once BAC is activated with its horizon set. The run queue's "BAC's fuel
export" for row 20 becomes "BAC's keyed sheets", which close-out corrects.

## Lead's calls

- **The SRS change is the template alone** (U293). The TYRE-322 erratum of
  21 Oct already stores every imported row as `IMPORT` "whatever record it was
  read from"; what changes is the file the import reads, so the prepared row
  amends that and nothing else. The fuel narrative (OI-05, Q8, the project
  brief §8) is rationale, not a requirement, and is left.
- **Columns by header name, others ignored** (D1, U294). The file's full
  layout is TYRE-453's, so this ticket must not depend on where its three
  columns sit or what else the file carries.
- **A trailer's odometer column is ignored, not an error** (D2 item 4). The
  sheet's odometer is the horse's, and a keyer copying it down every row of
  the sheet is the natural habit.
- **Dry run by default.** The commit needs `COMMIT=1`, so the command a
  person types first can only show what would happen. The catalogue load has
  no dry run; this one needs FR-IMP-005.
- **Differing odometers for one unit and day are errors, not "keep the
  higher".** In the product questions the lead proposed keeping the higher km,
  a fuel-record habit (several fills a day). With hand-keyed sheets, two km
  for one unit and day is a keying mistake, and the history cannot be
  corrected once written (DR-018), so the rows are refused for a person to
  fix.
- **ISO dates only** (D1): `DD/MM/YYYY` and `MM/DD/YYYY` overlap for the
  first twelve days of every month.
- **Errors collected, not raised one at a time.** The catalogue load refuses a
  file at its first problem (TY024, 000058:217-246); FR-IMP-004 asks for
  every error, so the import returns them as rows.
- **"Behind the horizon" means before it.** The horizon is the activation day
  (`provision-a-tenant.md:166`, `app.tenant_today`), and that day's
  inspections are live.
- **Manual entry's permission is `ManageAssets`**, the one the unit's other
  writes use (`fitments.go:145`, `units.go:785`).
- **Ties, the stricter neighbour; the trigger untouched** (D2 item 6, D5).
  Changing the trigger changes live submit (000076:501-526), outside this
  ticket; the pre-check and manual entry choose deterministically instead.
- **A manual reading on a day already holding one is refused**, whatever
  the source (D5), as D2 item 5 treats an imported reading.
- **A confirm step in the manual form, not a correction record** (D5). A
  confirm step catches the typo before the write at no schema cost.
- **The import owns the sheets' odometers; TYRE-453 reuses the template and
  the plumbing** (D2, Shared with TYRE-453; U293; TYRE-453's description).
- **The lock's predicate is "any imported row".** Every imported row is behind
  the horizon by construction (D2 item 3), so "a row imported behind it" and
  "an imported row" are the same set.

## Left to the builder

- The migration number, the routines' names and shapes, and the new
  SQLSTATEs (`api/internal/httpapi/refusal_codes.json` lists those taken).
- How the dry run rolls back (a final `ROLLBACK`, or a function argument).
- Whether D2's checks and D5's share one SQL helper. They must give the same
  answers.
- Where the panel sits in `UnitDetail.tsx`, and the API field's name.
- Whether `app_rw` needs a grant beyond what it holds; `INSERT` on the table
  is already granted (000001:575, with `UPDATE` and `DELETE` revoked by
  000012:547).
