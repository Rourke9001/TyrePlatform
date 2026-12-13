# Distance coverage counts what the wear rate rates; the forecast band is tenant configuration

Date: 2026-12-11. Tickets: TYRE-168 (bug, High), carrying TYRE-190's F10 and
TYRE-189's F4 (run queue row 19, `docs/implementation-order.md`; TYRE-168
c14259). Requirements: ADR-0010 rule 3 (coverage is disclosed), CHG-062 (the
coverage view), FR-ANL-001 to FR-ANL-005 and BR-ANL-001, BR-ANL-004 (the two
wear rates), CHG-113 (the forecast is a range), CLAUDE.md rules 2 and 5.
Rulings: TYRE-143 decision 9 (TYRE-168 c13018), pilot audit A19 and A22 (U147),
and U291 (owner, 11 Dec 2026, recorded on TYRE-168 and below). Status:
approved by the owner on 11 Dec 2026 (U292).

## Intent

A fleet manager who reads "km wear rate available for N of M vehicles" beside a
column of km wear rates must find the two agree. Today they cannot: the
coverage view counts one source and the rates read another. After this change
the coverage figure counts exactly the units the km wear rate rates. In the
same migration, the removal forecast's band stops being four literals and
becomes tenant configuration, and the mm per month slope stops passing through
floating point.

## What is wrong

**TYRE-168.** `app.v_distance_coverage` (`000012_sponsor_answer_tables.up.sql:475`)
calls a vehicle covered when it has two or more rows in
`app.vehicle_odometer_reading`, the odometer timeline. The km wear rate,
`app.v_tyre_wear_rate` (`000011_sponsor_answer_surgery.up.sql:568`), reads the
inspection's odometer through `app.v_tyre_reading_odometer`
(`000009_wear_rate_and_removal_forecast.up.sql:13`). On the golden fixture the
ticket measured 0 of 3 vehicles covered beside 26 of 27 tyres `MEASURED`. A
trailer has no timeline of its own, so it can never count as covered, though
its tyres are rated from the rig's inspection odometer. Nothing in `api/` or
`web/` reads the view yet, and no suite section pins it, which is how the
disagreement survived.

**TYRE-190 F10.** `app.predicted_threshold_range`
(`000013_analytics_reconciliation.up.sql:203`, search path pinned by 000043)
widens the forecast by `months * 0.15`, `0.30` or `0.50` as the tyre's reading
count reaches 6, 4 or fewer. Two breakpoints and three widths are schema
literals. Rule 5 names bands.

**TYRE-189 F4.** `app.wear_rate_mm_per_month`
(`000013_analytics_reconciliation.up.sql:168`) computes `regr_slope(mm, day)`,
which Postgres defines only for `double precision`, so a numeric series is cast
to float, regressed in IEEE arithmetic and cast back. It is not money and
reaches no rand, but the result can depend on summation order, and 000013's
own comment argues the forecast must be reproducible.

## The owner's answer (U291)

Decision 9 said a unit is covered when its tyres have two or more
`v_tyre_reading_odometer` rows, and that a suite probe pins coverage to the
units the wear-rate view actually rates. Those two disagree when two readings
are closer than `wear_rate_min_distance_km` or a fitment moved between them.
Asked on 11 Dec 2026, the owner chose: **a unit is covered when at least one
tyre fitted to it carries a measured km wear rate** (option A). The banner can
then never read higher than the rates beside it. It refines decision 9 and
changes no SRS row: CHG-062 is a change of record, not SRS text, and
ADR-0010 rule 3 asks only that the denominator be disclosed, which this does.
No erratum is owed.

## The change

One migration pair, the next number after the last on `develop` (000077 at
the time of writing, so 000078 unless another lands first).

### D1. Coverage

`CREATE OR REPLACE VIEW app.v_distance_coverage`, keeping
`security_invoker = true` and its four columns, names, types and order
(`vehicles_total`, `vehicles_with_distance`, `vehicles_without_distance`,
`coverage_pct`), so the replacement needs no drop:

- The population is unchanged: the tenant's `ACTIVE` vehicles, one row per
  tenant that has any.
- A vehicle is with distance when at least one row of `app.v_tyre_wear_rate`
  for that `vehicle_id` has `wear_rate_status = 'MEASURED'`. Every other active
  vehicle, one with no fitted tyre included, is without distance.
- `coverage_pct` keeps its rounding and its NULL on an empty denominator.

The view reads `v_tyre_wear_rate`, the one definition of a measured km rate,
so coverage and the rates cannot drift apart again. The timeline stays as it
is; a second, timeline-based disclosure waits until something reads the
timeline (decision 9: cost per km, which H.1 defers). A comment on the view
names decision 9, the owner's answer of 11 Dec and ADR-0010 rule 3, and says
the old definition counted the timeline.

### D2. The forecast band

A new tenant key, `forecast_band_slack`: a JSON array of objects
`{"min_readings": <int>, "slack_pct": <number>}`, ordered by `min_readings`
descending. The tyre's band is the first entry whose `min_readings` is at most
its reading count, and the slack is `months * slack_pct / 100`. Today's
behaviour is exactly
`[{"min_readings": 6, "slack_pct": 15}, {"min_readings": 4, "slack_pct": 30}, {"min_readings": 2, "slack_pct": 50}]`.
A forecast needs two readings, so the last entry's `min_readings` is 2.

- `app.predicted_threshold_range` is replaced (`CREATE OR REPLACE`, same
  signature, same return columns, invoker rights, the `search_path` pin
  restated). It reads the key for the tyre's own tenant with
  `app.config_for(tenant, 'forecast_band_slack', <the end of today, UTC>)`,
  the instant `v_tyre_wear_rate` reads `wear_rate_min_distance_km` at
  (`000011_sponsor_answer_surgery.up.sql:608`), so a row written today is in
  force today. `config_for` is strict (`effective_from < p_before`, 000007:19),
  and a row cannot be dated before its transaction's `BEGIN` (000069), so a
  read at `now()` would never see a row written in the same transaction.
- No band applies, because the key is absent, no entry reaches the tyre's
  reading count, or the value is of a shape the function does not admit: the
  range is NULL and `basis` is `'NO_BAND_POLICY'`. A missing policy is shown,
  never filled in with a number nobody chose. A wrong shape is no band and
  never a raise, because the function runs per row of the view, so one raise
  would fail every forecast read the tenant makes (TYRE-168 CR-1). The shapes
  are a value that is not an array, and any entry whose `min_readings` or
  `slack_pct` is not a number, whose `min_readings` is not whole, or whose
  `slack_pct` is at or below 0 or above 100; one bad entry voids the list.
  Provisioning refuses more than this guard checks (an unsorted list, a last
  `min_readings` other than 2), and the guard reads such a list as a band.
- `app.v_removal_forecast` (000048) is replaced (`CREATE OR REPLACE`, same
  columns) so `forecast_status` says `'NO_BAND_POLICY'` too, in the branch
  that today says `FORECAST`, when the range came back for want of a band.
  The removal-forecast endpoint and the FR-DSH-009 tile filter on
  `forecast_status = 'FORECAST'` (`api/internal/httpapi/analytics.go:351`,
  `dashboard.go:235`), so such a tyre leaves their count exactly as a tyre
  does under a missing threshold policy today. Neither needs a code change:
  the API passes both strings through, and no web screen renders them. The
  case cannot arise for a provisioned tenant, since the migration and
  provisioning both write the key.
- Every tenant that holds configuration gets a first row of the key at
  `-infinity` with today's values, skipped where the tenant already holds the
  key, written exactly as 000076 writes `damage_types` (000076:16).
- A new tenant gets it through provisioning, like every other key: the value
  in `db/seeds/seed_policy.py` and `db/seeds/provision_template.json`, a
  validator in `db/seeds/provision_tenant.py` (a non-empty list, strictly
  descending `min_readings`, each a whole number of at least 2, the last
  exactly 2, each `slack_pct` a number above 0 and at most 100, and no
  entry's `slack_pct` below the one before it, so the band never collapses
  to a point and narrows as readings accumulate, FR-ANL-004), the key in
  `db/tests/provision/provisioned.sql`'s list, and a row in
  `docs/runbooks/provision-a-tenant.md`'s key table (line 308 or near it).
  Generators change, never generated SQL (`.claude/rules/db-seeds.md`).

### D3. The slope in numeric

`app.wear_rate_mm_per_month` is replaced with the same signature, return
columns and `LANGUAGE sql STABLE` with no pin (db/CLAUDE.md, Adding a function:
a SQL table function a view is built over stays inlinable). The slope is the
ordinary least-squares slope computed from explicit `numeric` sums,
`(n*Sxy - Sx*Sy) / (n*Sxx - Sx*Sx)`, with each `day` taken from the tyre's
first reading day so the sums stay small. The `count >= 2` and positive-variance
guard, the sign, `* 30.44` and `round(..., 4)` are unchanged. Nothing in the
body is `double precision`. It has two readers, `v_removal_forecast` and the
capture's cohort average (`api/internal/httpapi/capture.go:326`); both take
the new rate with no change, and the capture tests that pin the average pass
unchanged.

### Down file

Restores 000012's view, 000013's two function bodies with their comments (the
lesson TYRE-189 F6 records), 000043's pin on `predicted_threshold_range` and
000048's `v_removal_forecast`, and deletes a `forecast_band_slack` row the up
wrote only where it is still the baseline: a `-infinity` row that holds the
default value and has no later row of the key for its tenant (TYRE-168 AO-1).
A baseline a tenant has written over stays, since it could not return: the up
skips a tenant that holds the key. 000070's down matches on the default value
too (`000070_photo_record_and_settings.down.sql:26`).

## Checks

All in `db/tests/004_tests.sql`, as `app_login`, against the golden fixture.

1. **Coverage pin.** For BAC, `v_distance_coverage` returns the expected
   counts as literals written in the test, worked out by hand from the fixture
   and stated in its comment. A probe asserts `vehicles_with_distance` equals
   `count(DISTINCT vehicle_id)` over active vehicles of `v_tyre_wear_rate` rows
   with `MEASURED`, computed in the test, and that a trailer is among the
   covered when the fixture rates one.
2. **Coverage edges, rolled back.** A vehicle whose only tyre's two readings are
   closer than the minimum distance is not covered. A vehicle with no fitted
   tyre counts in the total and not as covered. A non-active vehicle is in
   neither.
3. **Band unchanged.** Every existing forecast pin (from line 1825 on, and the
   horizon pins near 9518) passes unchanged, which proves the seeded values
   reproduce today's band.
4. **Band is read, not written.** In a rolled-back block, a later
   `forecast_band_slack` row with a different width moves the range of a named
   tyre to a hand-computed date pair. A row whose lowest entry is above the
   tyre's reading count gives a NULL range, `basis = 'NO_BAND_POLICY'` and
   `forecast_status = 'NO_BAND_POLICY'`, and the tyre leaves
   `app.removal_forecast_within`'s horizon.
5. **No literal left.** `pg_get_functiondef` of `predicted_threshold_range`
   contains none of `0.15`, `0.30`, `0.50`.
6. **No float in the slope.** `pg_get_functiondef` of `wear_rate_mm_per_month`
   names neither `regr_slope` nor `double precision` nor `float8`, and the
   existing rate pins (for example `2102BAC15`'s) hold to four places.
7. **Provisioning.** The provisioning tests accept the template with the new
   key and refuse each malformed shape the validator names.

`make db-test`, `make db-test-privileged` and the Appendix E and J pins pass
unchanged; no exception, valuation or isolation result moves.

## Non-goals

- No API field, dashboard tile or banner reads coverage. Nothing aggregates
  the km wear rate today, so nothing yet needs the disclosure on screen.
- No timeline-based coverage (decision 9).
- No change to `v_tyre_reading_odometer`, `v_tyre_wear_rate` or which rate
  the forecast uses, and no change in `api/` or `web/`.
- No ManageConfig screen for the new key.
- TYRE-190's F3 landed in #72 and is not touched.

## Release

The migration writes configuration rows for every existing tenant, so staging
and production take it through the migration job like any other migration
(U280). No step is owed after the merge.

## Lead's calls

- **Which odometer rows count.** Only rows with an odometer: `inspection.odometer`
  has been nullable since 000011 (`000011_sponsor_answer_surgery.down.sql:80`
  restores the NOT NULL). D1 reaches this through `MEASURED`, which already
  requires both odometers.
- **The band's shape.** One key holding an ordered list, not five scalar keys,
  so the breakpoints and widths cannot be configured out of step. Backfilled
  as 000070 and 000076 do; absent gives a named basis, as `NO_THRESHOLD_POLICY`
  and `NO_MIN_DISTANCE_POLICY` do.
- **The band's instant.** The end of today, UTC, as `v_tyre_wear_rate` reads
  its tenant key (000011:608), through `config_for`'s strict edge (000007:19).
- **No band.** A named status and basis, `NO_BAND_POLICY`, beside
  `NO_THRESHOLD_POLICY` in `v_removal_forecast` (000048), rather than
  `FORECAST` with no dates.
- **No erratum.** U291 refines decision 9; no SRS row defines the coverage
  denominator (Confluence search of the SRS pages for "distance coverage",
  11 Dec 2026, found none).
- **The slope.** Least squares from explicit numeric sums. Postgres defines
  `regr_slope` only for `double precision`
  (https://www.postgresql.org/docs/16/functions-aggregate.html, Aggregate
  Functions for Statistics).
- **Scope.** The view and its suite pin only; `rg v_distance_coverage api web`
  finds nothing.

## Left to the builder

- The migration number, and whether the band reader is inline in
  `predicted_threshold_range` or a small helper (a helper needs the revokes and
  pin db/CLAUDE.md lists).
- The fixture's coverage counts, worked out by hand for Check 1.
- Where the new suite blocks sit among the existing forecast sections.
