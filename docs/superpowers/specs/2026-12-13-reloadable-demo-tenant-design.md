# The demonstration tenant reloads dated from the load day

TYRE-510. Owner ruling U298 (12 Dec 2026, TYRE-510 c14629): Demonstration
Fleet on staging is where anyone with a demo sign-in tries what is built, and
typing into it is fine. OR-TRN-003 and U92, U116 set what the tenant is
(`docs/runbooks/provision-a-tenant.md`, The demonstration tenant). No SRS
requirement is changed.

## Intent

`db/seeds/gen_seed_demo.py` writes `demo_tenant.sql`: the Appendix E and J
fixture under demonstration names, with fixed dates. Its two inspections fall
on 28 June and 23 July 2026, so on staging every unit reads stale, no
inspection task ever falls due, and the forecast's dates are already past. The
only documented way to reset the tenant drops all of staging.

This change dates the demonstration rows from the day the file loads, fills
in what a tryout needs (depots, groups with units, schedules, tasks overdue,
due today and upcoming, raised exception records, and the demo sign-ins with
Demo Driver on the horse), and makes the file its own reset, so the owner can
reload the tenant on staging whenever it has gone stale or been typed into.

## Goals

- G1. Every date and timestamp the demonstration file writes is the
  fixture's own value moved forward by one whole number of days, worked out
  in SQL at load time, so the latest sheet's day is the load day minus 2 in
  the tenant's timezone (owner, Product questions 1). The earlier sheet then
  sits 27 days back, inside the 28-day `reading_staleness_days` window
  (`db/seeds/seed_policy.py:104`), and every unit reads fresh.
- G2. The generated file is deterministic: no date is computed in Python.
  `003_seed_fixture.sql` is byte-identical to what develop generates, so CI's
  determinism hash (`Makefile:163`) holds for both files.
- G3. The file loads two more depots, "Demo Tyre Store" (STORE) and "Demo
  Retreaders" (RETREADER), the names option A used on staging (c14629).
- G4. The horse (`HORSE`) and the first trailer (`LINK6`) are in Long haul,
  the second trailer (`LINK12`) in Regional (owner, Product questions 3).
- G5. Each of the three units has its own `inspection_schedule`, every 7
  days, and one OPEN `inspection_task` citing it: the horse's due today, the
  first trailer's due 3 days ago, the second trailer's due in 4 days, each
  day being the tenant's (owner, Product questions 2). A task's `due_at` is
  the tenant-local last microsecond of its due day, the convention
  `app.create_inspection_task` documents
  (`db/migrations/000038_inspection_task_write.up.sql:108`), so the horse's
  task reads due today, not overdue, until the tenant's day ends.
- G6. The file raises the tenant's exception records with
  `app.evaluate_exceptions()`, as `003_seed_fixture.sql` does for the fixture
  tenants, so the exceptions screen holds the 19/11/9 set as records.
- G7. The file is its own reset (Lead's call 2): run on a database that
  already holds Demonstration Fleet, it removes that tenant and loads a fresh
  one, in one transaction.
- G8. `db/tests/provision/demo.sql` proves the load: D1, D3 and D4 as
  today, D2 and D5 rewritten (Lead's calls 4 and 6), and new checks for G1,
  G3, G5, G6 and G11.
- G9. `make db-provision-test` loads the file as `provision_owner`, a role
  that does not bypass RLS (step 15, as today), then reloads it twice in a
  row over the loaded tenant as the `tyreadmin` stand-in, with `demo.sql`
  passing after each load. Step 15b's odometer import keeps passing.
- G10. `docs/runbooks/provision-a-tenant.md`, The demonstration tenant,
  becomes "Load or reset the demonstration tenant": generate, load with the
  sign-in values (G11), check. There is no separate re-link step.
- G11. The load writes the tenant's three sign-ins, the Demonstration Fleet
  ORG_ADMIN, Demo Driver (DRIVER) and Demo Controller (CONTROLLER), from psql
  variables the runbook passes on the command line: each one's sign-in
  subject and email. Their values stay outside the public repo, so the
  runbook shows placeholders, and a load without them stops on psql's
  undefined variable and writes nothing. Inside the same load, before the
  tasks, Melusi's open trip on the horse ends at the load instant and Demo
  Driver's starts then, on the horse's rig, so the tasks and any capture
  belong to Demo Driver (owner, Product questions 4; Lead's call 7). Users
  invited in the app during a tryout are gone after a reset, which is what a
  reset is.

## Non-goals

- A larger estate (several rigs over months). The ticket leaves it for
  later.
- Any change to the fixture tenants, `003_seed_fixture.sql`, the suite's
  pins, or what `make db-reset` loads.
- Any migration, grant or app-role change.
- A schedule or task for the reset itself. The owner runs it by hand.
- Production. The demonstration tenant is staging only (U116), and nothing
  here changes that.

## Anti-goals

- The reset never touches a tenant other than Demonstration Fleet. Staging
  also holds Sandbox Fleet, and the local database holds the fixture tenant
  under the same id (Lead's call 2).
- Nothing in the file names BAC or lets a fixture person sign in: D2 and the
  BAC-strings probe in step 15 still hold. No sign-in subject or email is
  committed.
- No figure is re-pinned. If the shift moves 19/11/9 or the value at risk,
  that is a bug in the shift, not a new pin.

## Constraints

- Rule 3. The reset deletes this tenant's readings, fitments and events.
  This is an admin act, as `tyreadmin` on staging only, which the owner
  agreed to under U298 (TYRE-510 description). The app role's grants and
  the append-only triggers do not change. The delete reaches those rows
  only through the `ON DELETE CASCADE` foreign keys from `app.tenant`.
  The local schema has no row trigger on DELETE that would refuse a
  cascade: only `reading_measurement`'s governing-tread and ordinal
  triggers, and the `vehicle_tag_map` audit trigger.
- `app.display_code_counter` references the tenant with NO ACTION, and its
  DELETE is withheld from `app_rw` on purpose (000030). The reset deletes
  that row first, as `tyreadmin`.
- Rule 1. The file binds `app.tenant_id` before it writes, as today, and
  every row it writes is the bound tenant's. The rehearsal loads it under a
  role that does not bypass RLS.
- Seeds: change the generator, never the generated SQL
  (`.claude/rules/db-seeds.md`).
- `history_horizon` stays the load day (FR-TEN-021, D1). The shifted
  readings sit behind it as imported history would.

## Approach

`fixture_body` gains a way to write each date or timestamp literal through
a hook on `FixtureNames`. The fixture's hook returns the literal unchanged,
so `003_seed_fixture.sql` stays byte-identical. The demonstration's hook
returns the literal plus a day count that the file computes once, near its
top, from `app.tenant_today` of the tenant's timezone and the fixture's
latest sheet day. Because every date moves by the same whole number of days:

- times of day, the 25 days and 10,000 km between the sheets, and the wear
  rates all stay the same;
- `app.v_exception` reads no clock (000077), so 19/11/9 holds;
- the value at risk reads the latest readings, not the date, so D4 holds.

Then the demonstration-only rows: the two depots, group membership by
`UPDATE` of the three vehicles or by writing `operating_group_id` on insert,
the three schedules, the three tasks, and `app.evaluate_exceptions()` at the
end.

The reset sits at the top of the same file, before the tenant insert: delete
the counter row and the tenant row where both the fixed id and the name
"Demonstration Fleet" match. On a fresh database it deletes nothing.

Alternatives weighed:

- **Shift by UPDATE after a fixed-date load.** Readings and inspections are
  written once (rule 3, `TY020`), so no.
- **Compute the date in Python.** This breaks determinism (G2) and dates
  the file from when it was generated, not when it was loaded.
- **Separate reset script, run before the load (the ticket's three
  steps).** A failure between the two leaves staging with no demonstration
  tenant. One transaction leaves the old one in place (Lead's call 2).
- **Tasks from `app.generate_inspection_tasks` with a back-dated day.** It
  issues one task per unit, due `as_of + interval_days` (000060:1345), so
  three different due days would need three intervals that a tryout then
  shows as odd schedules (Lead's call 3).

## Lead's calls

1. **One whole-day shift for every date, computed in SQL at load.** It keeps
   every pin and every interval, and it is the only form that leaves both
   files deterministic. Source: `app.v_exception` in
   `db/migrations/000077_exception_dual_mates.up.sql` reads no clock;
   `Makefile:163` hashes both files.
2. **The file is its own reset, in one transaction, guarded by id and
   name.** PostgreSQL rolls back the whole transaction on any error
   (`ON_ERROR_STOP` and the single `BEGIN`/`COMMIT` already in the file), so
   a failed reload keeps the old tenant. Matching the name as well as the id
   means a mistaken load on the local database, where the fixture tenant has
   the same id under another name, deletes nothing and stops on the tenant's
   primary key. This replaces the ticket's separate delete-then-load steps.
   The runbook and the rehearsal run the same file, so the rehearsal proves
   what staging runs. Source:
   https://www.postgresql.org/docs/16/tutorial-transactions.html;
   `db/seeds/gen_seed_demo.py` (one transaction today).
3. **Tasks are loaded as rows, citing their schedules.** This is the same
   way the fixture loads its inspections rather than calling
   `app.submit_inspection`. Each task is OPEN, with `schedule_id` set and
   `due_at` at the end of its due day in the tenant's timezone (G5). The
   nightly generator skips a unit that already holds an OPEN task on that
   schedule (000060:1345), so it adds none on top. Source:
   `db/migrations/000060_per_trip_assignment.up.sql:1345`.
4. **D5 checks group membership, not its absence.** Today D5 fails any
   grouped unit, so that D3 and D4 would be the fixture's figures. G4 groups
   all three units. D5 now checks the two groups are active and hold exactly
   the units G4 names, and D3 and D4 left unchanged prove grouping moves no
   figure. Source: `db/tests/provision/demo.sql` D5.
5. **The reloads run as the `tyreadmin` stand-in, the first load as
   `provision_owner`.** Step 17 already migrates a database as a role shaped
   like `tyreadmin`, so the reset is proven under the ownership rules staging
   has, and step 15's first load keeps proving RLS binds the file. Source:
   `scripts/provision-tenant.test.sh` steps 15 and 17. The rehearsal passes
   made-up subjects and emails for G11.
6. **D2 checks who can sign in, not that nobody can.** No fixture user
   carries a subject; exactly the three users G11 writes do, with the roles
   it names. The no-branding and no-consent halves stay. Source:
   `db/tests/provision/demo.sql` D2.
7. **The trips are written in the load, before the tasks.** The ticket and
   the product answer had the runbook move the trip with `app.end_trip` and
   `app.start_trip` after the load. That cannot work. The demonstration
   tenant carries `due_inspection_blocks_trip` on
   (`db/seeds/seed_policy.py:127`, U148), and `app.trip_start_blockers`
   (`db/migrations/000060_per_trip_assignment.up.sql:1490`) counts the
   horse's task due today and the first trailer's overdue one, so
   `app.start_trip` would refuse Demo Driver on every reset. Turning the rule
   off for this tenant would hide U148 from the tryout. Instead, the load
   writes Melusi's trip ended and Demo Driver's open, as rows, the way the
   fixture writes its trips (`db/seeds/gen_seed_fixture.py:326`), at an
   instant when no task exists yet. After that the rule binds as in
   production: Demo Driver's next trip waits on the due inspections. The
   sign-ins move into the load for the same reason: the trip needs Demo
   Driver's user row, and a one-step load leaves no window in which the
   tenant has nobody who can administer it.

## Left to the builder

- Where the day count lives: a psql variable, a temporary table, or an
  expression repeated in each literal. Whatever reads best, as long as the
  file stays one transaction and deterministic.
- Which literals in `fixture_body` the hook wraps. Every date or timestamp
  the demonstration tenant writes moves, so a unit test proves that no
  fixed fixture date survives in the demonstration file.
- Which database the rehearsal uses for the stand-in reloads (step 17's, or
  one of its own), and how the runbook's placeholders read.
- The psql variable names, and the sign-ins' display names, depot scope and
  the trip's `started_by`, following `docs/runbooks/provision-a-user.md` and
  the fixture's own trip rows.
- The new `demo.sql` checks' wording and numbering, each raising
  `FAIL D<n>` as the others do.
- Whether step 15b's odometer file needs dates behind the new horizon.
  Today they sit in January and February 2026 and the horizon is the load
  day, so they should still be history.
- Updating `.claude/rules/db-seeds.md` and the generated file's header
  comment to say what the file now holds.

## Definition of done

- A load on a local database shows units inspected within the staleness
  window, a task due today and one overdue, and the 19/11/9 exception set
  raised as records (`demo.sql`).
- The reload runs twice in a row in `make db-provision-test`, as the
  `tyreadmin` stand-in, with `demo.sql` passing each time.
- After the merge, the owner runs the reset on staging and the demo sign-ins
  work. This step is owed by the owner after the merge.
- `make check` exits 0.
