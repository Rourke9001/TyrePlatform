# Database rules in detail

What the SQL cannot show about a table, role or function: what a value means, what to load
first, where a date may come from, and the limits the owner accepted. Read the section of the
one you change, then its functions, triggers and grants. A change to one updates its section.

The app writes these tables through their functions. Never add another way in (ADR-0024).

`app.refuse_update()` refuses an edit of a `threshold_policy`, `configuration`, `target_pressure`,
`tenant_consent` or `photo` row from every role, the owner's too.

## The capture

`inspection.vehicle_id` is the unit the inspection was opened for. Each reading names its own
unit. To ask whether an inspection read a unit, use `app.inspection_read_unit`. For a unit's
newest inspection, use `app.v_latest_unit_inspection`.

A reading flagged "Not the tyre I expected" keeps the tyre the phone showed, and the flag adds a
warning beside it. Storing it with no tyre would hide a worn or damaged one, because
`app.reading_findings` says nothing about a reading that names none.

An inspection is corrected with `app.void_inspection` and a new one.

## fitment and tyre_event

`app.fit_tyre`, `app.remove_tyre` and `app.rotate_tyres` write `fitment`. They and every other
movement of a tyre write `tyre_event`. A rotation closes each moved tyre's fitment, opens its new
one and records an event.

`tyre_event.compensates_event_id` is there for a correction. No function writes it yet.

**Two movements at one instant.** A movement may carry the same instant as the tyre's last one.
`app.tyre_in_estate_asof` orders by `occurred_at`, then `recorded_at`, and `recorded_at` is the
start of the transaction. So when one transaction writes two state events at one instant, nothing
says which came later.

## threshold_policy, configuration and target_pressure

A change is a new row. Stamp it with `DEFAULT now()` or a later instant worked out in SQL, never
with one from a client's clock or from before the transaction's `BEGIN`: there is no tolerance.

The first row of a scope, or of a configuration key, is dated `-infinity`, whether provisioning
writes it or a migration that ships a new key. One dated `now()` can never be given an earlier
baseline. Two `target_pressure` rows overlap when size and class each match, or are NULL on
either side.

**The accepted window.** A row dated `now()` takes effect at the writer's `BEGIN` and is seen only
after its `COMMIT`. A figure stored between the two can come out differently when it is worked out
again. So keep that transaction short, as `db/CLAUDE.md` says. The transaction that creates a
tenant is the exception, because nobody can see that tenant before it commits. Refusing the row
at commit would close the window, but it would also refuse `DEFAULT now()`.

## tenant_consent

A change of consent is a new row through `app.record_consent`, dated after the purpose's latest
row. A row dated in the future is refused, because it would become the current consent and lock
out every later record. Deleting a tenant deletes its consents.

## tyre_receipt

A receipt moves forward through its own functions, and never ahead of its tyres' prices.

## Trips, nominations and tasks

`app.start_trip`, `app.end_trip` and `app.nominate_for_task` stamp `now()`, the start of the
caller's transaction. Call them in a transaction that lasts one request (`store.InActorTx`). A new
nomination takes the place of the last.

`trip.combination_id` is the rig as it stood when the trip started. A rig can change during a
trip, so read the truck's open rig at the instant in question, never this column.

A closed task's `closed_at` is what the reads of who was responsible judge a past instant by.

`vehicle_driver` is the history of assignments from before trips. Nothing reads it for a decision.

## exception

`app.evaluate_exceptions()` closes, refreshes and raises records against `app.v_exception` for the
bound fleet (ADR-0027). It runs one pass at a time for each fleet, under advisory lock class 243.
The daily job takes class 371 first.

The guard `exception_moves_once` is `STABLE`, so it judges by the snapshot of the statement that
fired it. An inspection or a void that commits while the pass runs cannot refuse the pass its own
close. The racing write's own pass sees it next. The guard does not run the rule view: a condition
that still holds comes back at the next pass as a new record.

A wheel has the worst colour of its open records and of `app.v_wheel_now`, so a problem that a person
closed leaves the wheel its colour. That view judges the newest standing reading of the wheel's tyre on
this unit since the tyre was fitted, by the rules of the wheel where the tyre is now, and counts a pair
only for a reading taken at this wheel.

A record's timeline is its rows in `app.audit_log`.

## retread_job

The job is the only store of a return's tread and cost, and what its turnaround is worked out
from. `app.log_retread_return` writes the return onto the open job, in the transaction that writes
its event and its casing valuation. After that the job is final.

## tyre_difference_dismissal

One row for each dismissed report, written by `app.dismiss_tyre_difference`. A report leaves
`app.v_tyre_difference` through that row, or when its fitment closes.

## photo

`app.record_photo` answers a replay of a recorded id with the row it holds. The database sets the
storage key, so no caller chooses where the bytes live.

## casing_estimate_by_size and tyre_price_list

A changed figure is a new row with a later `effective_from`. Once a size has an estimate, or the
tenant holds a tyre of it, `app.provision_catalogue` refuses an estimate dated before the current
UTC day, because it would change valuations already worked out.

## vehicle_odometer_reading

Its writers are `app.submit_inspection`, `app.odometer_import_commit` and
`app.record_odometer_reading`. All of them, the capture read included, ask `app.odometer_bounds`.

- Every writer on one unit waits for the one before it to commit, and then checks against its
  reading. For that `app.check_odometer_plausible` first writes the unit's row, which moves
  `updated_at` and `updated_by` and files no audit entry.
- One reading for each source a day. A typed reading is refused on a day that holds any. An
  inspection can still add a second, never below the day's highest. The next day's climb runs from
  the day's highest.
- These readings feed capture's pre-fill, its odometer check, and the latest reading on the unit
  page. The wear rate for each kilometre and the distance coverage read each inspection's own
  odometer, so an imported or typed reading never changes them.
- Load history only through `app.odometer_import_commit`, which keeps it behind the fleet's
  `history_horizon`. That horizon is fixed once it holds an imported row.

## Where a tyre is

`tyre.current_depot_id` is the last depot recorded for a tyre, and not always where the tyre is. A
scrapped, sold or lost tyre keeps the depot it left from. One returned to stock with no depot named
keeps the breakdown supplier's. To show or filter by place, leave out fitted and disposed tyres, and for a
tyre in stock count only a depot of type `DEPOT` or `STORE`. `app.v_tyre_register` does.

## The daily job's role and listing

`app.active_tenant_ids()` lists the tenants for the daily job (ADR-0025). It belongs to the
migrating role, so row security is off inside it and its body is its only tenant boundary. It takes
no argument and returns ids only, and only `app_job` may run it.

`app_job` is the job's login: a member of `app_rw`, bound by row security, with that one grant of
its own. A new grant goes on `want` in `pg_temp.app_job_grant_faults` (`db/tests/helpers.sql`).

## Loading readings from outside

Never load `reading_measurement` with triggers off. `session_replication_role = replica`, which
`pg_restore --disable-triggers` and most bulk loaders use, turns off every trigger on the table.
`reading.governing_tread_mm` then stays NULL, and the valuation and the exceptions see nothing.

Ordinary `INSERT` and `COPY` both work. Number the ordinals from 1 with no gaps, in the order the
readings were taken. One measurement is a valid set. Put the anatomy in `position`, and state
`orientation_known` on every row: `false` where outer, centre and inner did not apply. A history
that cannot be numbered is a question about what the data means. Answer it before the load.
