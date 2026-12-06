# Pilot measures

How to read the pilot's exception figure from the stored exception records
(TYRE-243, ADR-0027).

## Critical exceptions actioned within 48 hours

The figure the pilot agreement (section 11.2) asks for, as the owner set it
(U264 item 4): of the CRITICAL exceptions raised in a period, how many were
marked actioned or closed within 48 hours.

Read it with three things in mind:

- `raised_at` is when the platform raised the record: after the submit,
  void, removal or rotation that brought the reading in, or at the daily
  job. It is not when the tyre crossed its threshold, which the platform
  cannot know.
- A record the system closed (the tyre left its position, a later
  inspection no longer put it under the rule, the rule was turned off, or
  its inspection was voided) counts as actioned at its close.
- A record still open at the end of the period counts as raised and not
  within, however young it is. Run the figure for a period that ended at
  least 48 hours ago.

## Running it

Connect as `app_login`, the role the API uses, which does not bypass row
security (CLAUDE.md rule 1). In Azure, open psql with the Key Vault
`database-url` as `provision-a-tenant-catalogue.md`, Before any SQL, shows,
and check `current_user` the same way. Locally, `make db-shell` opens psql
as `app_login`.

Save the query below to a file and run it with the variables on the
command line:

```bash
psql "$DSN" -v tenant=<tenant id> -v from=2026-12-01 -v to=2026-12-07 -v hours=48 -f critical-actioned.sql
```

or feed the file on standard input. Never pass it with `-c`: psql sends a
`-c` string as written, and `:'from'` arrives unexpanded
(`docs/lessons.md`, 2026-10-15).

`from` and `to` are the tenant's calendar days, both included, read in the
tenant's own time zone (rule 6). `hours` is the bound, 48 for the agreement.

```sql
BEGIN;
SELECT set_config('app.tenant_id', :'tenant', true);

-- :from and :to are the tenant's calendar days, inclusive; :hours the bound.
WITH w AS (
  SELECT (:'from'::date)::timestamp AT TIME ZONE t.timezone AS lo,
         (:'to'::date + 1)::timestamp AT TIME ZONE t.timezone AS hi
    FROM app.tenant t WHERE t.id = app.current_tenant_id())
SELECT count(*) AS raised,
       count(*) FILTER (WHERE LEAST(e.actioned_at, e.closed_at)
                              <= e.raised_at + make_interval(hours => :hours)) AS within
  FROM app.exception e CROSS JOIN w
 WHERE e.tenant_id = app.current_tenant_id()
   AND e.severity = 'CRITICAL'
   AND e.raised_at >= w.lo AND e.raised_at < w.hi;

ROLLBACK;
```

`raised` is the CRITICAL records raised in the period and `within` those
marked actioned or closed within the bound. The figure is `within` of
`raised`. The transaction only reads, so it ends in `ROLLBACK`.

Against the fixture after `make db-reset`, as BAC with `from` and `to` the
tenant's today and `hours` 48, it reads `raised` 11 and `within` 0: the
eleven CRITICAL records the reset's pass raised, none yet acted on.
