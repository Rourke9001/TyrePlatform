# db/

Rules about tyres live here, in SQL, so that there is one copy and it can be tested
against known figures. `make db-reset && make db-test` must pass.

## A migration

A change is one new file, `migrations/NNNNNN_name.up.sql`, with no down file, and its line in
`migrations.sum`, which `make fmt` writes. Never edit one that is on `develop`: it has already run
somewhere.

- **To change a function or view, edit its file in `routines/`**, then run `make db-reset` and
  `make db-migration N=short_name`, which writes the next migration. Where that stops, write the
  `DROP` by hand first. CI compares the files with the database.
- Before you drop a trigger, constraint, policy or revoke, say what holds its rule instead. Drop
  any other object nothing uses in the migration that makes it unused. Ask the owner only when
  that would lose stored data, and make the migration raise if there is any.
- The API that is already running must keep working after your migration has run. Add
  first, and remove in a later release.
- A change to which rows a view returns, or to a figure, is a product question. Ask it first.

## A table

```sql
CALL app.enable_tenant_rls('app.your_table'::regclass);
```

It needs a `tenant_id` column. Its foreign keys to other tenant tables include
`tenant_id`, and its unique keys start with it. A partitioned table needs the call on the
parent and on each partition.

A rule about more than one row is a `UNIQUE` or `EXCLUDE` constraint, or a trigger that
writes the parent row. A check inside a function loses a race. When one does, move the rule into
the table, never a lock into the function.

Decide who may write it. **Prefer no direct write at all**: revoke `INSERT`, `UPDATE` and
`DELETE` from `app_rw`, and write through one function owned by `app_writer`, as
`app.start_trip` does. A trigger that freezes a row for every role stays, and a function that must
check ahead of a trigger calls the function the trigger calls. While `app_rw` can insert into a
table, a trigger whose lookup finds no row refuses the write. If the app updates the table in
place, add it to the list in check 4.

A table that belongs to no tenant holds only platform facts. The app reads it, only a
migration writes it, and it goes on the suite's tenant-free lists with its reason.

## A view

```sql
CREATE VIEW app.v_thing WITH (security_invoker = true) AS ...
```

Say it again each time you replace one, or the view returns every tenant's rows.

A `LATERAL` subquery with no `FROM` of its own that calls a resolver, and whose row is read more
than once, needs `OFFSET 0`, or Postgres runs the resolver for each use. Before you add an index,
`EXPLAIN` its query on the `make db-volume` data: `make db-explain` covers the dashboard only. A
stored summary of other tables gets an ADR.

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
- Row security does the tenant filtering. A function that the database admin's work reaches (a
  runbook or load calls it, one of its writes fires it as a trigger, or such a function calls it)
  names the bound tenant or the row's own tenant in every statement, and has a case in 005. Name
  it elsewhere only where an index needs it.
- A message that reaches a person is written for that person. A refusal gets its own
  SQLSTATE when the app does something different with it, and every code is listed in
  `api/internal/httpapi/refusal_codes.json`. A change that splits a code updates the speakable
  list and every form that could receive the old one.
- A new refusal anywhere on the way a phone submits, in Go or in SQL, needs the same check
  on the phone before the driver starts. If the driver could not have known, accept the
  inspection and record a warning. A tenant, scope or malformed-payload refusal stays a refusal.

## Money

`numeric`, never a float. Round a caller's amount into a `numeric(12,2)` variable before
you use it, because Postgres ignores the precision on a parameter, and refuse `NaN`: it
passes `>= 0`. `app.tread_value` and `app.rand_per_mm` are the only copies of the
valuation arithmetic.

## Days

Use `app.tenant_today()`. Never cast an instant to a date without the tenant's timezone, and turn
a day into an instant with `app.tenant_day_instant`, never a cast.

## Records that never change

A wrong inspection is voided and captured again. A wrong fitting is closed and fitted
again. Any other wrong event is answered by a new event. A changed setting, rule or price is
a new row with a later date. Grants and triggers hold this. Before you change one of these
tables, read its section in `docs/database-rules.md`.

Write a settings row inside one short request, never one held open for a person or a network
call. Run the exception pass after the row has committed, never in the same transaction.

## Tests

- A test that proves a requirement names it in the title it prints, never in a comment:
  `\echo '== 90. FR-FIT-016 refuses a tyre already fitted'`.
- See a new test fail. A test of a refusal checks the message as well as the code.
- Date a planted setting `-infinity`, or use a later as-at day: a back-dated row is refused.
- To compare two versions of a view, compare every column of every row, on the fixture and
  on `make db-volume`.
- A case that `app_login` cannot reach goes in `005_privileged.sql`. Set it up as `postgres`, then
  `SET LOCAL ROLE` to the role under test and assert `current_user` before the probe. Stay as
  `postgres` only to test what must bind every role.
