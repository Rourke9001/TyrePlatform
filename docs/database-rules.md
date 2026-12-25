# Database rules in detail

`db/CLAUDE.md` loads with any file under `db/` and gives each rule in a line
or two. This file holds the whole of each one. Before you change a table, role
or function named here, read its section. A change to one updates its section
here, and its line there when the rule itself moves.

## Written-once tables

### The capture: inspection, readings, warnings, absent spares

`inspection` is written once too (000040): `UPDATE` is granted on
`(state, void_reason)` only, and `inspection_written_once` allows exactly one
transition — to `VOIDED`, with a reason, once; a voided row is frozen.
`reading`, `reading_measurement`, `inspection_warning` and
`inspection_absent_spare` also refuse an `INSERT` whose inspection was
committed by an earlier transaction (`TY020`; the last two since 000066,
U251), so a submitted reading cannot gain a measurement, nor a submitted
capture a warning or an absent spare. Correcting a capture is
`app.void_inspection` and a new capture.

`app.inspection.vehicle_id` is the unit the capture was opened for, and each
reading names its own unit. To ask whether an inspection read a unit, use
`app.inspection_read_unit`; for a unit's newest one, use
`app.v_latest_unit_inspection`.

A reading flagged "Not the tyre I expected" keeps the tyre the phone showed,
and the flag only adds a warning beside it. The rules in `app.v_exception`
that judge one tyre skip a reading with no tyre, so storing a flagged reading
without one would hide a worn or damaged tyre.

### fitment and tyre_event

`tyre_event` is append-only by its grants: `app_rw` holds no `UPDATE` or
`DELETE` on it (000001). A correction is a new event, and the table has
`compensates_event_id` for it, which no function writes yet.

`fitment` keeps `UPDATE`, because closing a fitment is an update of its
`removed_*` columns; only `DELETE` is revoked (000018). The
`fitment_written_once` trigger (000032) bounds that update to one shape: the
statement that sets `removed_at` is the only one that may write the removal
tread, odometer, reason or distance, no column of the fitting ever moves, and
a closed row is frozen (`TY014`). `removal_does_not_predate_fitment` holds the
order of the two instants. A rotation writes both tables: it closes each moved
tyre's fitment, opens its new one and records an event.

`app.fit_tyre`, `app.remove_tyre` and `app.rotate_tyres` write `fitment`.
`tyre_event` is written by those and by every other movement of a tyre:
receiving, dispatching, transferring, a retread's return and the rest. `app_rw`
still holds `INSERT` on both tables, so a raw insert can add a row that no
function checked. Moving the `fitment` writes behind functions is TYRE-496, row
43 of `docs/implementation-order.md`. No ticket yet covers `tyre_event`'s.

### threshold_policy

`threshold_policy` is written once too (000054): `UPDATE` is revoked from
`app_rw`, and `threshold_policy_written_once` refuses an `UPDATE` from any
role (`TY023`). A change is a new row dated no earlier than the `BEGIN` of
the transaction that writes it; `threshold_policy_not_backdated` refuses an
earlier `effective_from`, except an empty scope's first row at `-infinity`
(SRS §5.1, errata E1). There is no tolerance, so a writer stamps `DEFAULT
now()` or a later instant computed in SQL, never one taken from a client
clock or before its `BEGIN`. A tenant's first row decides its history:
provisioning that writes a first row dated `DEFAULT now()` can never add a
`-infinity` baseline afterwards, and the tenant's history before that row
stays UNVALUED.

### configuration and target_pressure

`configuration` and `target_pressure` are written once too (000069,
TYRE-432), by `threshold_policy`'s rules: `UPDATE` is revoked from
`app_rw`, `configuration_written_once` and `target_pressure_written_once`
refuse an `UPDATE` from any role, and `configuration_not_backdated` and
`target_pressure_not_backdated` refuse an `effective_from` before `now()`
(`TY023`). Each allows one earlier instant, `-infinity`: a `configuration`
key the tenant has no row for, and a `target_pressure` row no row of the
tenant overlaps, where two rows overlap when size and class each match or
are NULL on either side (U268). Each holds one row per tenant, scope and
instant.

### tenant_consent

`tenant_consent` is written once too: `UPDATE` and `DELETE` are revoked
from `app_rw` (000012), and `tenant_consent_written_once` refuses an
`UPDATE` from any role (`TY027`, 000059), because the runbook connects as
the owning role. `DELETE` stays grant-only, since a tenant's deletion
cascades through its ledger (DR-014). A change of consent is a new row
through `app.record_consent`, dated after the purpose's latest row (U144).
`tenant_consent_not_future_dated` refuses a row dated after `now()` from
every role (`TY027`, 000062), since it would become the current consent
and lock out every later record.

### tyre_receipt

`tyre_receipt` is edited in place, but only through `UPDATE (price_state,
invoice_number)` (000059). `tyre_receipt_moves_once` allows four moves,
never from a final state and never ahead of its tyres' prices, so the
receipt's own functions are the way to move one. `tyre.receipt_id` is held
fixed by the `tyre_receipt_fixed` trigger, since `app_rw` holds `UPDATE` on
every `app.tyre` column but `brand_pending`, `receipt_id` included.

### tyre.brand_pending

`app.tyre.brand_pending` is held by its grant (000062): `app_rw` holds `UPDATE`
on every other column of `app.tyre`, so only `app.mark_code_on_sidewall`,
running as `app_writer`, clears the flag, and section 77a fails until a new
column has its own grant. `app_rw` keeps `INSERT`, so a raw insert can still
plant a tyre with any flag.

### Two movements at one instant

`app.fitment_instant_ok` and `app.place_movement` refuse only an instant
before the tyre's last movement, so a movement at that same instant is
admitted (000067). `app.tyre_in_estate_asof` orders a tyre's state events by
`occurred_at`, then `recorded_at` (000016), which defaults to the writing
transaction's `now()` (000001), so it cannot say which of two state events
at one instant is later when one transaction wrote both.

### Trips, nominations and tasks

A trip ends once (000060). `app_rw` holds neither `INSERT` nor `UPDATE` on
`app.trip` and no `INSERT` on `app.inspection_task_nomination` (000061), so
`app.start_trip`, `app.end_trip` and `app.nominate_for_task` are the writers,
running as `app_writer` (ADR-0024). `trip_ended_once` still holds an end's
shape for every role: it refuses any other change, a second end, or an end at
any instant but the transaction's `now()` (`TY028`), and records the bound
actor as `ended_by`, whoever the caller names. Each of the three stamps
`now()`, the start of the caller's transaction. A session that holds its
transaction open therefore starts, ends or nominates at its own `BEGIN`,
earlier than the call, and an end dated so changes who held a task and which
captures were admitted for whatever committed in between. The API's window is
one request (`store.InActorTx`), and nothing in the repo bounds a raw
`app_login` session's, since it sets no transaction timeout. The owner accepted
the window rather than bound it, as U131 did for policy rows (U218, 16 Nov
2026). The app role dates trip and nomination history no earlier than the start
of the caller's transaction. `inspection_task_nomination` is insert-only: a new
nomination supersedes the last, and `UPDATE` and `DELETE` are revoked. A closed
task keeps its state, completing inspection and reason:
`inspection_task_closes_once` refuses a move out of `COMPLETED` or `CANCELLED`,
or a change to `completed_inspection_id` or `cancelled_reason` once closed
(`TY018`), and stamps `closed_at`, which the responsibility and capture reads
judge a past instant by. An INSERT may plant a past close, never a future one
(`TY018`). A task completed by an UPDATE or planted completed by an INSERT
cites an inspection of its unit or one that read it
(`app.inspection_read_unit`, `TY018`). A task not completed is given or planted
with no citation, and one not cancelled with no cancellation reason (`TY018`).
The responsibility and capture reads judge by a task's `vehicle_id`,
`created_at` and `due_at` too, so `app_rw` holds
`UPDATE (state, cancelled_reason, completed_inspection_id)` on
`inspection_task` only.

`app.trip.combination_id` is the rig as it stood when the trip started. A rig
can change during a trip, so read the truck's open rig at the instant in
question, never this column.

`vehicle_driver` is the history of assignments before trips, with `INSERT`,
`UPDATE` and `DELETE` revoked, and nothing reads it for a decision.

### exception

An exception record moves forward once (000068, ADR-0027). `app_rw` holds
`UPDATE` on the columns a move writes (state, assignee, the two notes and a
close's reason and citations) and on the ones the pass refreshes (the
inspection last seen on, its instant, the measure and threshold, and the
detail); where and from what the record was raised are outside the grant.
`exception_moves_once` refuses a move its state does not allow, any change to a
closed record, a note or a close's reason written outside its move, a close by
hand with no note or no one bound, a system close whose reason does not hold
against the facts it reads (the rule still on, the inspection not voided, the
tyre still at its position, a cited event that is not the one, or a cited
inspection that fails `app.inspection_clears_exception`: not the unit's latest
standing sheet, not later than the record's, or not a reading of what the rule
asks), and a change of the inspection last seen on to anything but the unit's
latest standing sheet, later than the record's unless the record's was voided
(`TY030`). The guard is `STABLE`, so it reads under the snapshot of the
statement that fired it and judges the unit's latest sheet as that statement
did: a sheet or a void committed while the pass's statement runs cannot refuse
the pass its own close or repoint, and the racing write's own pass then sees
it. It does not run the rule view, so a raw `CLEARED` close that cites the
latest sheet while that sheet still shows the condition is admitted; the next
pass raises the condition as a new record. It does not guard the last-seen
figures either: a pass rewrites any that differ from the view's row for the
record, so a forged figure lasts until the next pass while the view raises the
record, and stands while it does not. It refuses an assignee who is not a
controller, an org admin or a depot manager of the unit's depot (`TY031`). It
stamps `raised_at`, `acknowledged_at`, `actioned_at`, `closed_at` and
`closed_by` itself, so no writer chooses them. `app.evaluate_exceptions()`
closes, refreshes and raises against `app.v_exception` for the bound fleet, one
pass at a time per fleet under advisory lock class 243 (the daily job takes 371
first). The record's timeline is its `app.audit_log` rows, written by
`exception_audited`.

### retread_job

A retread job is final once returned (000071, TYRE-287, U275). `app_rw`
holds `UPDATE` on `retread_job`, since `app.log_retread_return` writes the
return onto the open job. `retread_job_returns_once` refuses, from any
role (`TY036`), any change to a row whose `returned_at` is set; on an open
row, a change to any column but the return's own (U276); and a return with
no RETURNED or SCRAPPED event citing the job written in the same
transaction, with its tyre still `AT_RETREADER`, or with no casing
valuation citing the job. It does not compare what those rows say, so a
raw session that writes all three lands a return. The job is the only store of a return's tread and cost, and
the store its turnaround is computed from.

### tyre_difference_dismissal

`tyre_difference_dismissal` is written once (000076, TYRE-448, U287):
`UPDATE` and `DELETE` are revoked from `app_rw`. It holds one row per
dismissed tyre report, written by `app.dismiss_tyre_difference`, and a
report leaves `app.v_tyre_difference` by that row or by its fitment
closing.

### photo

`photo` is written once (000070, TYRE-152, U271): `UPDATE` is revoked from
`app_rw`, and `photo_written_once` refuses an `UPDATE` from any role
(`TY035`). `app.record_photo` is the API's writer and answers a replay of a
recorded id with the row it holds. A raw insert is judged by
`photo_is_held_to_its_reading` all the same: it names a reading of an
inspection the bound user captured (`TY032`), takes the next slot at that
reading, and is refused past `photo_max_per_position` in force at `now()`
(`TY034`), the unique slot constraint holding the limit against two writers
at once. It sets the storage key itself, so no writer chooses where the
bytes live. `DELETE` has been revoked from `app_rw` since 000018.

### casing_estimate_by_size and tyre_price_list

`casing_estimate_by_size` and `tyre_price_list` are insert-only for
`app_rw` (000058): a changed figure is a new row with a later
`effective_from` (FR-CFG-042). `app.provision_catalogue` refuses an estimate
dated before the current UTC day once its size has an estimate or the
tenant holds a tyre of the size, since it would re-price valuations already
computed (FR-CFG-051, U135). A size's first estimate may be dated back only
until the tenant holds such a tyre, so a new tenant loads its estimates
before its tyres.

### vehicle_odometer_reading and the history horizon

`vehicle_odometer_reading` is insert-only for `app_rw` (000012:547). Its
three writers are `app.submit_inspection`, `app.odometer_import_commit` and
`app.record_odometer_reading` (000079, TYRE-322). What holds what:

- The UNIQUE key `(tenant_id, vehicle_id, reading_date, source)` holds one
  reading per source per day.
- `odometer_plausibility` (000021) checks each insert for order and the
  daily ceiling against the rows committed when it runs. It asks
  `app.odometer_fit`, which classifies against `app.odometer_bounds`
  (000081), so it refuses exactly what the import and manual entry refuse.
  Before it,
  `odometer_history_queued` (000080) writes the unit's `app.vehicle` row, so
  every writer on one unit, in every role, waits for the one before it to
  commit and then checks against its reading (U295, TYRE-505). That write
  advances the unit's `updated_at` and `updated_by` and files no audit
  entry. Manual entry takes the same lock before its check, never `FOR
  SHARE`, which the write would have to upgrade.
- The rule that a day holds one reading whatever its source belongs to
  `app.record_odometer_reading` alone. A submit, or a raw
  `app_login` insert under another source, can still put a second reading
  on the day, refused below the day's highest (U310). The next day's climb
  runs from the day's highest, and a reading's climb to the day after runs
  to that day's highest, which the reading becomes the base of (U311 as
  amended).
- Two concurrent manual entries for one unit and day queue on the unit's
  row, so the second is refused in `TY037`'s words. Only a caller that
  skips the route's lock can still meet the key's 409 `conflict`.

These readings feed capture's pre-fill and odometer check, and the latest
reading on the unit screen. The km wear rate and the distance coverage read
each inspection's own odometer, so an imported or typed reading never changes
them.

A fleet's `history_horizon` is fixed once it holds an imported row, for
every role (`TY039`, FR-TEN-021). A horizon update that races an import's
commit, or a raw `imported = true` insert as `app_rw`, can step round the
rule that imported history lies behind the horizon (U282).

### From COMMIT, not BEGIN

The guarantee holds from the row's `COMMIT`, not its `BEGIN`. A row dated
`now()` takes effect at the writer's `BEGIN` and is seen only once it
commits, so a read at an instant in between resolves without it and a later
read of the same instant resolves to it. A rate stored or an exception
judged inside that window can then re-resolve to another row (FR-VAL-020).
The gap is bounded by the writing transaction, so a `threshold_policy`,
`configuration` or `target_pressure` row is written by a transaction that
does nothing else and commits at once (U131). The
transaction that inserts a tenant row is the exception: it may write that
tenant's first policy rows beside everything else, because no other
transaction can see the tenant before it commits (TYRE-374). A
commit-time check against `clock_timestamp()` would close the gap but
refuses `DEFAULT now()` rows; it waits for the first route that writes
policy rows.

## Where a tyre is

`app.tyre.current_depot_id` is the last depot recorded for a tyre, not always
where the tyre is. A scrapped, sold or lost tyre keeps the depot it left from,
and a tyre returned to stock with no depot named keeps the breakdown
supplier's. To show or filter by a tyre's place, leave out disposed tyres, and
for a tyre in stock count only a depot of type `DEPOT` or `STORE`, as
`listTyres` does.

## The default grants

`SELECT` arrives by default on every table `postgres` creates in `app`:
000001's `ALTER DEFAULT PRIVILEGES IN SCHEMA app GRANT SELECT ON TABLES TO
app_rw` grants it the moment a table exists, before anyone decides whether
it is tenant-scoped. A blanket `GRANT ALL` run later (`db/CLAUDE.md`,
Append-only) is a separate, later hazard, not this one. `enable_tenant_rls` is
what makes the default ACL safe. Check 12 sweeps every table in `app`,
ordinary and partitioned (`relkind` `r` and `p`), not only tables with a
`tenant_id` column, so a table missing `ENABLE`/`FORCE` fails the build
regardless of the default ACL. A partitioned table needs
`enable_tenant_rls` on the parent as well as on each partition: a query on
the parent applies only the parent's policies.

The default ACL covers every relation kind, and a materialized view or a
foreign table cannot carry a policy, so check 12 refuses either one in `app`
outright. Derived rows that must be stored go in a table with RLS, the way
`valuation_snapshot` does.

## The daily job's role and listing

`app.active_tenant_ids()` (000063, ADR-0025) is the daily job's tenant
listing, the third of `db/CLAUDE.md`'s named definer exceptions (Adding a
function). Like `app.refresh_governing_tread` it is owned by the migrating
role and runs
with RLS off, so its body is its only tenant boundary, and check 8c pins
it. It takes no argument, returns ids only, and only `app_job` may execute
it. `app_job` is the daily job's login, a member of `app_rw` and nothing
else, which RLS binds as it binds `app_login` (section 80, P30). Its only
grant of its own in schema `app` is EXECUTE on the listing, and no default
privilege, role setting or parameter privilege names it. A new grant in
`app` goes on `want` in `pg_temp.app_job_grant_faults`
(`db/tests/helpers.sql`), since section 80 fails one it does not name (P31).

## Loading readings from outside

Never load `reading_measurement` with triggers disabled.
`session_replication_role = replica`, which is what `pg_restore
--disable-triggers` and most bulk loaders use, switches off every trigger on
the table rather than the one being avoided. `reading_measurement_governs`
goes with it, so `reading.governing_tread_mm` is left NULL and the valuation
and exception views see nothing (TYRE-254).

Nothing forces that choice. Ordinary `INSERT` and ordinary `COPY` both satisfy
the ordinal check, and it constrains numbering rather than completeness: one
measurement is a valid set, so is two. Number ordinals densely from 1 in
capture order, put the anatomy in `position`, and state `orientation_known`
on every row, `false` where the outer/centre/inner convention did not apply
(FR-IMP-009). The column has no default, so a row that leaves it out is
refused (CHG-011 as amended, TYRE-175). A history that cannot be numbered
1..n is a question about what the data means, to answer before the load.
