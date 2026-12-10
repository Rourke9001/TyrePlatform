# db/

The domain model lives here, not in the API. See `docs/architecture.md` for why.

## Before you change anything

`make db-reset && make db-test` must pass **as `app_login`**, not as `postgres`.
Check 0 in the suite asserts this. A run as a superuser bypasses RLS and every
isolation assertion silently becomes vacuous while still printing PASS.

The one file that runs as `postgres` is `db/tests/005_privileged.sql`
(`make db-test-privileged`): it stages what `app_login` cannot, a composite
FK removed inside a transaction it rolls back, to watch a definer-chain
backstop fire, a tenant with no threshold policy in force, which rows
written once leave no `app_login` route to, or a policy row dated days before
the transaction that writes it, which no role may write (TYRE-299). P11 and
P12 stage a role that bypasses RLS, as the Azure admin may, and a platform
catalogue entry, which only a migration's role writes (TYRE-369). P20 to P27
are TYRE-472's: P20 holds section 34's trip overlap probes, P21 a trip's end
rules on trips planted an hour back, and P22 the CHECK, NOT NULL and composite
FK refusals on both tables, each probed as `app_writer`. P23 to P25 hold the
cases of sections 76e, 76h and 76i that need a past trip or nomination,
probed as `app_login`. P26 shows the `app_writer` shape check fails on each
fault it looks for, and P27 that row security binds `app_writer`, beside a
BYPASSRLS control. P28 does the same for `app.mark_code_on_sidewall` and
the three tables it writes, and P29 holds a retread return's pattern to the
bound fleet under a role that bypasses RLS (TYRE-99). P30 plants a tenant in
each state, which `app_login` cannot, and probes `app_job` after `SET LOCAL
ROLE`: the tenant listing, and that row security binds it (TYRE-371). P31
plants grants, role settings and a parameter privilege on `app_job` and
shows section 80's check of them names each, since check 4 sweeps the app
login's UPDATE, DELETE and TRUNCATE rights on every table but reads INSERT on
eight named tables only, and no suite file logs in as `app_job`. P34 edits
and back-dates a `configuration` and a `target_pressure` row as `postgres`,
which no grant binds, and P35 removes a configured key, which only a
superuser can once rows are written once.
P36 plants a fleet with no pressure targets and probes U268's first-row
rule as `app_login`, and P37 proves each first-row check names its tenant,
as `postgres`, since row security hides the other fleet from `app_login`.
P38 to P43 hold the suite cases whose reader resolves at `now()` or a past
as-at day, with the row staged as P8 stages its policy row (TYRE-432).
P44 probes an edit of a photograph's record as `app_job` and `app_writer`,
which no grant lets through, and as `postgres`, which only
`photo_written_once` refuses; P45 stages a per-position limit dated a
second back and probes it as `app_login` (TYRE-152).
Both files load `db/tests/helpers.sql` first, a pg_temp prelude
of the helpers they share, so a section cut from either needs it too.

What 005 proves: a block that runs as `postgres` proves nothing about
isolation, and a probe run after `SET LOCAL ROLE` to `app_login`,
`app_writer` or `app_job`, which asserts `current_user` first, does. Five
rule 1 proofs live only there, because no `app_login` route reaches them:
since 000061, the WITH CHECK of `trip` and of `inspection_task_nomination`
(P27) and section 34's cross-tenant EXCLUDE probe (P20); since 000063,
`app_job`'s own binding and the listing only it may call (P30). `make
db-test` stays the suite, and `make test` and CI run both on every build
(NFR-SEC-005).

## Schema changes are migrations

A change is a new pair `migrations/NNNNNN_name.up.sql` + `.down.sql` (next
number in sequence, golang-migrate). Never edit a migration that is already
on `develop` — it has run somewhere and will not run again, and a hook
refuses the edit (TYRE-250). A down file never retires what its up did not
create, and an up retires an earlier object only when a decision orders
it. A DROP followed by its CREATE, under the same or a new signature,
retires nothing. `make db-reset` owns destruction.

Numbering spans directories because it is load order: migrations, then
`seeds/002` and `003`, then the suite `tests/004`.

## Adding a table

Three things, all of them, every time:

```sql
CALL app.enable_tenant_rls('app.your_table'::regclass);
```

That procedure does `ENABLE`, `FORCE`, and a policy with both `USING` and
`WITH CHECK`. Without `FORCE`, the table owner bypasses RLS — and the owner is
the role migrations run as. Without `WITH CHECK`, a caller can *write* rows
into another tenant even though it cannot read them.

`SELECT` arrives by default on every table `postgres` creates in `app`:
000001's `ALTER DEFAULT PRIVILEGES IN SCHEMA app GRANT SELECT ON TABLES TO
app_rw` grants it the moment a table exists, before anyone decides whether
it is tenant-scoped. A blanket `GRANT ALL` run later (see Append-only,
below) is a separate, later hazard, not this one. `enable_tenant_rls` is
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

A tenant-free reference table is the one exception: a fact that belongs to
no tenant, such as `app.jurisdiction_tread_minimum` or the platform
catalogue's `app.platform_tyre_size`, `_brand` and `_pattern` (000058). It
takes `ENABLE` and `FORCE` and a `FOR SELECT USING (true)` policy instead of
`enable_tenant_rls`, its write privileges are revoked from `app_rw`, and a
migration is its only writer. Name it, with its reason, in each of the
suite's five tenant-free allowlists: checks 2, 4, 12 and 16, and 37b's
message.

Nothing to add to the isolation test: its sweep reads `pg_class` for every
table (`r` or `p`) with RLS on and a `tenant_id` column, so a new table
enrols itself. If it does *not* appear, that is the finding — check 12 fails
a tenant-scoped table that was never enrolled.

## Adding a view

```sql
CREATE VIEW app.v_thing WITH (security_invoker = true) AS ...
```

Not optional. A view without it executes with its **owner's** privileges, so
RLS is evaluated as the migration role and the view returns every tenant's rows
to any caller. Check 8b fails the build if you forget, which is the only reason
this is merely a footgun rather than a breach.

## Adding a function

Invoker rights, always, with three named exceptions, and a new definer needs a
review and a suite section before it lands (check 8c). The first is
`app.refresh_governing_tread` (000004, body since 000050, ADR-0021), which
runs with RLS off. A new function is executable by PUBLIC by default, so its
migration revokes EXECUTE from PUBLIC and app_rw: a caller who can execute it
can attach it as a trigger to a table of its own (section 67, TYRE-346). The
second is the write list, `app.start_trip`, `app.end_trip`,
`app.nominate_for_task` and `app.mark_code_on_sidewall` (000062), owned by
`app_writer`, a NOLOGIN role RLS binds (000061, ADR-0024). A new write-list
definer:

- is owned by `app_writer`, handed over with `GRANT CREATE ON SCHEMA app TO
  app_writer` before the `OWNER TO` and `REVOKE CREATE` after it, in the same
  migration, since `OWNER TO` needs the new owner to hold CREATE on the
  schema;
- has EXECUTE revoked from PUBLIC and granted to app_rw;
- is not a trigger function (section 67a);
- goes on the write list in check 8c and in section 67a
  (`db/tests/004_tests.sql`), and on `sigs` in 8e's
  `pg_temp.app_writer_faults` (`db/tests/helpers.sql`);
- comes with a migration that grants `app_writer` what its call tree needs,
  each grant naming the statement that needs it and each added to that
  helper's `want` list, since 8e fails a grant `want` does not name.

A migration that replaces one restates SECURITY DEFINER and the pin.

The third is `app.active_tenant_ids()` (000063, ADR-0025), the daily job's
tenant listing. Like the first it is owned by the migrating role and runs
with RLS off, so its body is its only tenant boundary, and check 8c pins
it. It takes no argument, returns ids only, and only `app_job` may execute
it. `app_job` is the daily job's login, a member of `app_rw` and nothing
else, which RLS binds as it binds `app_login` (section 80, P30). Its only
grant of its own in schema `app` is EXECUTE on the listing, and no default
privilege, role setting or parameter privilege names it. A new grant in
`app` goes on `want` in `pg_temp.app_job_grant_faults`
(`db/tests/helpers.sql`), since section 80 fails one it does not name (P31).

Every plpgsql routine pins `SET
search_path = app, pg_temp`, because plpgsql resolves unqualified names
when it runs and would otherwise follow the caller's path (TYRE-181). A
`LANGUAGE sql` table function that a view is built over carries no pin:
the planner inlines
those and a SET clause blocks the inlining (000036). Check 8d holds both
halves. A write-surface function names its inputs with the `p_` prefix,
and one whose whole request is a single jsonb names it `p_payload`, as
`app.submit_inspection` does. The pure valuation functions keep Appendix
E's argument names. `app.receive_tyres(payload)` predates the rule and
keeps its name, because a rename is a migration and breaks a caller that
names the argument (TYRE-213). Cite this section from a migration; do not
restate it.

Everything the governing-tread definer reaches, including the snapshot reconcile and
`app.tyre_valuation_asof`, runs with RLS off. A lookup there that finds its
rows through a tenant-leading index must name the tenant in its text, or
the planner cannot use the index and one tenant's submit grows with every
tenant's history (TYRE-259). A primary-key probe needs no tenant. Suite
section 65 pins the three predicates in place. The fitment one has no index
to use yet, and `app.tyre_in_estate_asof` names no tenant (both TYRE-347).

## Money

`numeric`, never `real` or `double precision`. `app.tread_value()` and
`app.rand_per_mm()` are the only implementations of the valuation arithmetic
that may exist anywhere in this codebase. Check 7 pins them to the fifteen
worked examples in SRS Appendix E — all fifteen, to the cent.

## Append-only

`reading`, `reading_measurement`, `tyre_event` and `audit_log` have `UPDATE`
and `DELETE` revoked from `app_rw`. Correcting a reading means appending a
compensating event, never rewriting one.

`inspection` is written once too (000040): `UPDATE` is granted on
`(state, void_reason)` only, and `inspection_written_once` allows exactly one
transition — to `VOIDED`, with a reason, once; a voided row is frozen.
`reading`, `reading_measurement`, `inspection_warning` and
`inspection_absent_spare` also refuse an `INSERT` whose inspection was
committed by an earlier transaction (`TY020`; the last two since 000066,
U251), so a submitted reading cannot gain a measurement, nor a submitted
capture a warning or an absent spare. Correcting a capture is
`app.void_inspection` and a new capture.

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

`tenant_consent` is written once too: `UPDATE` and `DELETE` are revoked
from `app_rw` (000012), and `tenant_consent_written_once` refuses an
`UPDATE` from any role (`TY027`, 000059), because the runbook connects as
the owning role. `DELETE` stays grant-only, since a tenant's deletion
cascades through its ledger (DR-014). A change of consent is a new row
through `app.record_consent`, dated after the purpose's latest row (U144).
`tenant_consent_not_future_dated` refuses a row dated after `now()` from
every role (`TY027`, 000062), since it would become the current consent
and lock out every later record.

`tyre_receipt` is edited in place, but only through `UPDATE (price_state,
invoice_number)` (000059). `tyre_receipt_moves_once` allows four moves,
never from a final state and never ahead of its tyres' prices, so the
receipt's own functions are the way to move one. `tyre.receipt_id` is held
fixed by the `tyre_receipt_fixed` trigger, since `app_rw` holds `UPDATE` on
every `app.tyre` column but `brand_pending`, `receipt_id` included.

`app.tyre.brand_pending` is held by its grant (000062): `app_rw` holds
`UPDATE` on every other column of `app.tyre`, so only
`app.mark_code_on_sidewall`, running as `app_writer`, clears the flag, and
section 77a fails until a new column has its own grant. `app_rw` keeps
`INSERT`, so a raw insert can still plant a tyre with any flag (TYRE-99
spec, Non-goals).

`app.fitment_instant_ok` and `app.place_movement` refuse only an instant
before the tyre's last movement, so a movement at that same instant is
admitted (000067). `app.tyre_in_estate_asof` orders a tyre's state events by
`occurred_at`, then `recorded_at` (000016), which defaults to the writing
transaction's `now()` (000001), so it cannot say which of two state events
at one instant is later when one transaction wrote both.

A trip ends once (000060). `app_rw` holds neither `INSERT` nor `UPDATE` on
`app.trip` and no `INSERT` on `app.inspection_task_nomination` (000061), so
`app.start_trip`, `app.end_trip` and `app.nominate_for_task` are the
writers, running as `app_writer` (ADR-0024). `trip_ended_once` still holds an
end's shape for every role: it refuses any other change, a second end, or an
end at any instant but the transaction's `now()` (`TY028`), and records the
bound actor as `ended_by`, whoever the caller names.
Each of the three stamps `now()`, the start of the caller's transaction. A
session that holds its transaction open therefore starts, ends or nominates
at its own `BEGIN`, earlier than the call, and an end dated so changes who
held a task and which captures were admitted for whatever committed in
between. The API's window is one request (`store.InActorTx`), and nothing in
the repo bounds a raw `app_login` session's, since it sets no transaction
timeout. The owner accepted the window rather than bound it, as U131 did
for policy rows (U218, 16 Nov 2026). The app role dates trip and nomination
history no earlier than the start of the caller's transaction.
`inspection_task_nomination` is insert-only: a new nomination supersedes the
last, and `UPDATE` and `DELETE` are revoked. A closed task keeps its state,
completing inspection and reason: `inspection_task_closes_once` refuses a
move out of `COMPLETED` or `CANCELLED`, or a change to
`completed_inspection_id` or `cancelled_reason` once closed (`TY018`), and
stamps `closed_at`, which the responsibility and capture reads judge a past
instant by. An INSERT may plant a past close,
never a future one (`TY018`). A task completed by an UPDATE or planted
completed by an INSERT cites an inspection of its unit or one that read it
(`app.inspection_read_unit`, `TY018`). A task not completed is given or
planted with no citation, and one not cancelled with no cancellation reason
(`TY018`). The responsibility and capture reads
judge by a task's `vehicle_id`, `created_at` and `due_at` too, so `app_rw`
holds `UPDATE (state, cancelled_reason, completed_inspection_id)` on
`inspection_task` only.
`vehicle_driver` is the history of assignments before trips, with
`INSERT`, `UPDATE` and `DELETE` revoked, and nothing reads it for a
decision.

An exception record moves forward once (000068, ADR-0027). `app_rw` holds
`UPDATE` on the columns a move writes (state, assignee, the two notes and a
close's reason and citations) and on the ones the pass refreshes (the
inspection last seen on, its instant, the measure and threshold, and the
detail); where and from what the record was raised are outside the grant.
`exception_moves_once` refuses a move its state does not allow, any change
to a closed record, a note or a close's reason written outside its move, a
close by hand with no note or no one bound, a system close whose reason
does not hold against the facts it reads (the rule still on, the
inspection not voided, the tyre still at its position, a cited event that
is not the one, or a cited inspection that fails
`app.inspection_clears_exception`: not the unit's latest standing sheet,
not later than the record's, or not a reading of what the rule asks), and
a change of the inspection last seen on to anything but the unit's latest
standing sheet, later than the record's unless the record's was voided
(`TY030`). The guard
is `STABLE`, so it reads under the snapshot of the statement that fired it
and judges the unit's latest sheet as that statement did: a sheet or a void
committed while the pass's statement runs cannot refuse the pass its own
close or repoint, and the racing write's own pass then sees it (CR2-1). It
does not run the rule view, so a raw `CLEARED` close that cites the latest
sheet while that sheet still shows the condition is admitted; the next pass
raises the condition as a new record (spec, lead's call 18; U266). It does
not guard the last-seen figures either: a pass rewrites any that differ
from the view's row for the record, so a forged figure lasts until the
next pass while the view raises the record, and stands while it does not
(D2 C6). It
refuses an assignee who is not a controller, an org admin or a depot
manager of the unit's depot (`TY031`).
It stamps `raised_at`, `acknowledged_at`, `actioned_at`, `closed_at` and
`closed_by` itself, so no writer chooses them. `app.evaluate_exceptions()`
closes, refreshes and raises against `app.v_exception` for the bound fleet,
one pass at a time per fleet under advisory lock class 243 (the daily job
takes 371 first). The record's timeline is its `app.audit_log` rows,
written by `exception_audited`.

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

`tyre_difference_dismissal` is written once (000076, TYRE-448, U287):
`UPDATE` and `DELETE` are revoked from `app_rw`. It holds one row per
dismissed tyre report, written by `app.dismiss_tyre_difference`, and a
report leaves `app.v_tyre_difference` by that row or by its fitment
closing.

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

`casing_estimate_by_size` and `tyre_price_list` are insert-only for
`app_rw` (000058): a changed figure is a new row with a later
`effective_from` (FR-CFG-042). `app.provision_catalogue` refuses an estimate
dated before the current UTC day once its size has an estimate or the
tenant holds a tyre of the size, since it would re-price valuations already
computed (FR-CFG-051, U135). A size's first estimate may be dated back only
until the tenant holds such a tyre, so a new tenant loads its estimates
before its tyres.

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

Careful: a blanket `GRANT ALL ON ALL TABLES IN SCHEMA app TO app_rw` in a later
migration silently undoes those revokes. Check 4 catches it.

Check 4 treats `UPDATE` as deny-by-default: it fails on any table the app
role can update, at table or column level, that is not on its allow-list.
A new table the app edits in place goes on that list in the same change;
everything else stays a record of fact (TYRE-309).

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

## Seeds

`tenant_library.py` is the **single source of truth** for the axle
configuration library and the exception rule catalogue, and SRS Appendix I
was produced from the same model, so the spec and the seed data cannot
drift. `seed_policy.py` holds the policy values a tenant starts from. Every
generator and the provisioning path read both, so a provisioned tenant and
the fixture tenants cannot drift apart either. Change the generator, never
the generated SQL. The output is gitignored and CI asserts it is
deterministic.

A real tenant's catalogue comes from two functions, never from a
generator. `app.seed_tenant_catalogue()` copies the platform catalogue into
the bound tenant, and `app.provision_catalogue(p_payload jsonb)` loads the
tenant's own file (`docs/runbooks/provision-a-tenant-catalogue.md`,
TYRE-369). The fixture generators call neither, so each fixture tenant keeps
exactly the catalogue its generator writes.

`provision_tenant.py` writes one real tenant from a provisioning file kept
out of the repository, and its SQL calls `app.seed_tenant_catalogue()`
(`docs/runbooks/provision-a-tenant.md`, TYRE-374). The file's optional
`operating_groups` key gives the tenant its groups; without it the tenant
has none (TYRE-109). `app.v_estate_valuation`'s `OPERATING_GROUP` level
rolls the estate up by group, its NULL-key row every tyre in no group, so
the level sums to the tenant row (FR-RPT-017, suite section 89); no route
serves it yet (U280). `make db-provision-test`
proves it, with activation and the demonstration load, on databases of its
own, never `tyre`, and migrates one of them as a stand-in for `tyreadmin` to
prove 000061 to 000063 and 000067 to 000076 up, down and up again, and
000072 refused over a held count, and that `app_job` lists every
ACTIVE tenant through a listing that stand-in owns (TYRE-472, TYRE-371).

`gen_seed_volume.py` is the odd one out among the fixture generators: it
writes Sandbox Fleet's volume tenant for the dashboard read-path measurement
(TYRE-247) and is loaded only by `make db-volume`, never by `db-reset`, so
the verification suite stays defined on the pinned fixture. `gen_seed_demo.py`
writes `demo_tenant.sql`, the fixture's BAC tenant under demonstration names
for staging (U92, U116). It carries two operating groups, so a freshly
loaded demonstration tenant shows the unit form's picker; the fixture has
none. `db-reset` never loads it, because it reuses the
fixture's ids; `make db-provision-test` loads it into a database of its own.
CI hashes both with the other seeds.
