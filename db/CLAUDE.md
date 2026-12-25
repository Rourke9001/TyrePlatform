# db/

Rules about tyres live here, in SQL, so that there is one copy and it can be tested
against known figures. `make db-reset && make db-test` must pass. A check that fails prints
its number and what is wrong.

## A migration

A change is a new pair, `migrations/NNNNNN_name.up.sql` and `.down.sql`. Never edit one
that is on `develop`: it has already run somewhere.

- **To change a function or view, start from its newest version and change only what you
  need.** Leave its old comments behind: a new migration carries only comments that would
  still help a reader who has never seen the old one. Keep what the old one declared:
  `SECURITY DEFINER`, `SET search_path`, `security_invoker`, owner and grants.
- Before you drop a trigger, constraint, policy or revoke, say what holds its rule instead.
- The down file never gives back a write that was revoked.
- The API that is already running must keep working after your migration has run. Add
  first, and remove in a later release.
- If a change would alter which rows a view returns or what a figure comes to, that is a
  product question. Ask it before you build.

## A table

```sql
CALL app.enable_tenant_rls('app.your_table'::regclass);
```

It needs a `tenant_id` column. Its foreign keys to other tenant tables include
`tenant_id`, and its unique keys start with it. A partitioned table needs the call on the
parent and on each partition.

A rule about more than one row is a `UNIQUE` or `EXCLUDE` constraint, or a trigger that
writes the parent row. A check inside a function loses a race.

Decide who may write it. **Prefer no direct write at all**: revoke `INSERT`, `UPDATE` and
`DELETE` from `app_rw`, and write through one function owned by `app_writer`, as
`app.start_trip` does. Then no trigger has to guard the table. If the app does update
the table in place, add it to the list in check 4.

A table that belongs to no tenant holds only platform facts. The app reads it, only a
migration writes it, and it goes on the suite's tenant-free lists with its reason.

## A view

```sql
CREATE VIEW app.v_thing WITH (security_invoker = true) AS ...
```

Say it again each time you replace one, or the view returns every tenant's rows.

A `LATERAL` that calls a function and is read more than once needs `OFFSET 0`, or Postgres
runs the function again for each use. Measure with `make db-explain` before you add an
index.

## A function

- It runs with the caller's rights. Give it its owner's rights only when the app's own
  write to that table has been revoked. Then it must be owned by `app_writer`, be revoked
  from `PUBLIC`, and be added to the lists that checks 8c, 8e and 67a read. Only
  `app.refresh_governing_tread` and `app.active_tenant_ids` differ.
- A `plpgsql` function sets `search_path = app, pg_temp`. A plain SQL function that a view
  is built on does not, because that stops Postgres folding it into the view's plan.
- Parameters start with `p_`.
- Lock a truck, rig or tyre row with `FOR NO KEY UPDATE`, never `FOR UPDATE`, which also
  blocks an insert that only points at the row and so can deadlock an inspection being
  sent. A lock taken first in Go changes with its SQL function or after it, never before.
- A key the function casts out of its own `jsonb` payload is checked with
  `pg_input_is_valid` and refused by name: a raw call never passes through Go's checks.
- Row security does the tenant filtering. Name the tenant as well only in a function that
  runs with row security off, or where an index needs it to be used.
- A message that reaches a person is written for that person. A refusal gets its own
  SQLSTATE when the app does something different with it, and every code is listed in
  `api/internal/httpapi/refusal_codes.json`.
- A new refusal anywhere on the way a phone submits, in Go or in SQL, needs the same check
  on the phone before the driver starts. If the driver could not have known, accept the
  inspection and record a warning.

## Money

`numeric`, never a float. Round a caller's amount into a `numeric(12,2)` variable before
you use it, because Postgres ignores the precision on a parameter, and refuse `NaN`: it
passes `>= 0`. `app.tread_value` and `app.rand_per_mm` are the only copies of the
valuation arithmetic.

## Days

A day is the tenant's day. Use `app.tenant_today()`. Never cast an instant to a date
without the tenant's timezone.

## Records that never change

A wrong inspection is voided and captured again. A wrong fitting is closed and fitted
again. Any other wrong event is answered by a new event. A changed setting, rule or price is
a new row with a later date. Grants and triggers hold this. Before you change one of these
tables, read its section in `docs/database-rules.md`, or its grants and triggers in
`migrations/` if it has none.

Write a settings row inside one short request. Never hold that transaction open for a
person or a network call.

Never load `reading_measurement` with triggers off: the valuation would then see nothing.

## Tests

- A test that proves a requirement names it in the title it prints, never in a comment:
  `\echo '== 90. FR-FIT-016 refuses a tyre already fitted'`.
- See a new test fail before you trust it. A test of a refusal checks the message as well
  as the code, because several controls share one code.
- Date a planted setting before the day the function reads: `-infinity`, or a later as-at
  day. The policy tables refuse a back-dated row.
- To compare two versions of a view, compare every column of every row, on the fixture and
  on `make db-volume`.
- A case that `app_login` cannot reach goes in `005_privileged.sql`. Set it up as
  `postgres`, then `SET LOCAL ROLE` to the role under test before the probe. Stay as
  `postgres` only to test what must bind every role, and show that the case can fail.
