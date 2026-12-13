# db/

The domain model lives here, not in the API. See `docs/architecture.md` for why.

## Before you change anything

`make db-reset && make db-test` must pass **as `app_login`**, not as `postgres`.
Check 0 in the suite asserts this. A run as a superuser bypasses RLS and every
isolation assertion silently becomes vacuous while still printing PASS.

The one file that runs as `postgres` is `db/tests/005_privileged.sql`
(`make db-test-privileged`): it stages what `app_login` cannot, and its header
says what each case stages and why. Both files load `db/tests/helpers.sql`
first, a pg_temp prelude of the helpers they share, so a section cut from
either needs it too.

What 005 proves: a block that runs as `postgres` proves nothing about
isolation, and a probe run after `SET LOCAL ROLE` to `app_login`, `app_writer`
or `app_job`, which asserts `current_user` first, does. Five rule 1 proofs
live only there, because no `app_login` route reaches them: since 000061,
the WITH CHECK of `trip` and of `inspection_task_nomination` (P27) and section
34's cross-tenant EXCLUDE probe (P20); since 000063, `app_job`'s own binding
and the listing only it may call (P30). `make db-test` stays the suite, and
`make test` and CI run both on every build (NFR-SEC-005).

## Schema changes are migrations

A change is a new pair `migrations/NNNNNN_name.up.sql` + `.down.sql` (next
number in sequence, golang-migrate). Never edit a migration that is already
on `develop` — it has run somewhere and will not run again, and a hook
refuses the edit (TYRE-250). A down file never retires what its up did not
create, and an up retires an earlier object only when a decision orders
it. A DROP followed by its CREATE, under the same or a new signature,
retires nothing. `make db-reset` owns destruction. CI's migration check runs
each new one against the serving image (TYRE-508; the rule is in
`docs/runbooks/environment-release.md`, What this order rests on).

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

`SELECT` reaches `app_rw` by default on every table `postgres` creates in
`app`, and `enable_tenant_rls` is what makes that safe. Check 12 fails any table
in `app` without `ENABLE` and `FORCE`, and refuses a materialized view or a
foreign table, since neither can carry a policy. A partitioned table needs the
call on the parent and on each partition (`docs/database-rules.md`, The default
grants).

A tenant-free reference table is the one exception: a fact that belongs
to no tenant, such as `app.jurisdiction_tread_minimum` or the platform
catalogue's `app.platform_tyre_size`, `_brand` and `_pattern` (000058). It
takes `ENABLE` and `FORCE` and a `FOR SELECT USING (true)` policy instead of
`enable_tenant_rls`, its write privileges are revoked from `app_rw`, and a
migration is its only writer. Name it, with its reason, in each of the suite's
five tenant-free allowlists: checks 2, 4, 12 and 16, and 37b's message.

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
tenant listing, which runs with RLS off and which only `app_job` may execute. A
new grant to `app_job` in `app` goes on `want` in
`pg_temp.app_job_grant_faults` (`db/tests/helpers.sql`), since section 80 fails
one it does not name (`docs/database-rules.md`, The daily job's role and listing).

Every plpgsql routine pins `SET search_path = app, pg_temp`, because plpgsql
resolves unqualified names when it runs and would otherwise follow the
caller's path (TYRE-181). A `LANGUAGE sql` table function that a view is built
over carries no pin: the planner inlines those and a SET clause blocks the
inlining (000036). Check 8d holds both halves. A write-surface function names its inputs with the `p_` prefix,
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

These are held the same way, each by its grants and a trigger that binds every
role unless its line says otherwise. **Read a table's section in
`docs/database-rules.md` before you change it or write to it.**

- `inspection`: one move, to `VOIDED` with a reason. Its readings, warnings and
  absent spares take no later `INSERT` (`TY020`). A correction is
  `app.void_inspection` and a new capture.
- `threshold_policy`, `configuration`, `target_pressure`: a change is a new row
  dated no earlier than its transaction's `BEGIN`, by `DEFAULT now()` or a later
  instant computed in SQL (`TY023`). Only a scope's first row may be dated
  `-infinity`. Its transaction does nothing else and commits at once (U131),
  unless it is the one that creates the tenant (TYRE-374).
- `tenant_consent`: a change is a new row through `app.record_consent` (`TY027`).
- `tyre_receipt`, `retread_job`, `exception`: move forward only, through their own
  functions (`TY036` for a job, `TY030` and `TY031` for an exception).
- `trip`, `inspection_task_nomination`: written only by `app.start_trip`,
  `app.end_trip` and `app.nominate_for_task` (`TY028`), at the caller's `BEGIN`, a
  window the owner accepted (U218). A closed `inspection_task` keeps its state,
  citation and reason (`TY018`). Nothing reads `vehicle_driver` for a decision.
- `tyre.brand_pending`: held by its grant alone, so only
  `app.mark_code_on_sidewall` clears it. A new column on `app.tyre` needs its own
  grant (section 77a).
- `photo`: written by `app.record_photo` (`TY032`, `TY034`, `TY035`).
- `tyre_difference_dismissal`, `casing_estimate_by_size`, `tyre_price_list`,
  `vehicle_odometer_reading` (000012:547): insert-only by grant. A fleet holding
  an imported odometer row has its `history_horizon` fixed for every role (`TY039`).

Careful: a blanket `GRANT ALL ON ALL TABLES IN SCHEMA app TO app_rw` in a later
migration silently undoes those revokes. Check 4 catches it.

Check 4 treats `UPDATE` as deny-by-default: it fails on any table the app
role can update, at table or column level, that is not on its allow-list.
A new table the app edits in place goes on that list in the same change;
everything else stays a record of fact (TYRE-309).

## Loading readings from outside

Never load `reading_measurement` with triggers disabled, which is what
`pg_restore --disable-triggers` and most bulk loaders do: the valuation and
exception views then see nothing (TYRE-254). Number ordinals densely from 1 in
capture order and state `orientation_known` on every row
(`docs/database-rules.md`, Loading readings from outside).

## Seeds

Change the generator, never the generated SQL, which is gitignored.
`.claude/rules/db-seeds.md` says what each generator owns, and loads with
`db/seeds/`.
