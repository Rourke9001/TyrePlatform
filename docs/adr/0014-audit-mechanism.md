# ADR-0014: How mutations are audited

- **Status:** Accepted
- **Date:** 2026-09-02

## Decision

One generic row trigger, `app.audit_row_change()`, writes `app.audit_log`. A table with a
write path is audited: the ticket that adds the first write path attaches the trigger, after
insert and update, and after delete where the app may delete.

- **One entry for each changed row,** with the whole row before and after, the table, the
  row's id, the person, the session and the client's address. An update that changes nothing
  but the update stamps files no entry.
- **The tenant is the row's own,** not the session's as ADR-0013 rules for other inserts. A
  seed or a migration binds no tenant, and an entry filed under none could be read by nobody.
- **A table with no `id`** names, as the trigger's argument, the column its entries are filed
  under. The tag map files under its unit. A wrong name fails the first write.
- **No person on an entry** means that nobody was bound: a seed, a migration, a runbook, or
  work that runs for the tenant alone, such as the daily job.
- **An address that does not parse is stored as NULL.** A detail of the audit never fails the
  write it records.
- **When a closed tenant is deleted, its entries go with it** (FR-TEN-010, FR-AUD-008 as
  amended). The trigger files nothing for a row that its own tenant's deletion removes. Any
  other failure refuses the delete.
- **Session starts** are the one other kind of entry (ADR-0016, decision 9).

## Why

- The trigger sits on the row, so it covers a write from Go, from a SQL function and from a
  runbook alike. A new table costs one statement.
- An insert in each Go handler lost because it is only as reliable as the least careful
  handler, and it cannot see the rows that a SQL function writes.
- Streaming the database's log to another store lost because it needs a consumer to run and
  watch, and the audit does not have to live outside the database.

## Tables that are not audited, and why

Check 72a in `db/tests/004_tests.sql` names the audited ones.

- **Written once, never changed by the app:** `tyre_event`, `reading`, `reading_measurement`,
  `inspection_warning`, `inspection_absent_spare`, `vehicle_odometer_reading`,
  `casing_valuation`, `tenant_consent` and `photo`. Each row carries who made it and when, so
  it is its own record.
- **`valuation_snapshot`:** a cache that can be worked out again from readings and events for
  any date.
- **`display_code_counter`:** a counter. Its effect shows on the audited tyre.
- **No route writes them yet:** `user_depot`, `inspection_schedule`, `depot`,
  `operating_group`, `axle_configuration`, `position`, `target_pressure`, `exception_rule`
  and `notification`.
- **Tables with no tenant:** the app cannot write them.

The FR-AUD-001 erratum in the SRS reads the requirement as this list leaves it. Deleting a tag
link or a snapshot does not break DR-014: a link is a unit's label today, and a snapshot is a
cache. Neither is a business record.

## What this rules out

- An audit entry written by hand, in Go or in SQL.
- A rule or a figure worked out from the audit log. Add a column or a table instead. Showing
  the entries is fine, as an exception's timeline does (ADR-0027), but they hold whole rows,
  money included, so show named fields and never `before` or `after`.
- Pseudonymising a person without reaching the log. Entries for `app_user` hold the email
  address, name and staff number.
- A foreign key from an entry to the person. The entry must stand after the person's row
  changes.
