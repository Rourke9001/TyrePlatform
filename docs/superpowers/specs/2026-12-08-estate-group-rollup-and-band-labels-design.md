# Design: the estate valuation by operating group, and tread band labels from their bounds (TYRE-292, TYRE-270)

Ticket TYRE-292, raised from the TYRE-143 review sweep through TYRE-199, with
TYRE-270 riding in the same pull request as the pilot audit paired them
(U147, item B25 on TYRE-292 comment 13934; TYRE-270 comment 13920). The run
queue launches them together (`docs/implementation-order.md`, row 14;
TYRE-292 comment 14256). The owner's answers of 8 Dec 2026 are under "The
owner's answers".

**Requirements touched:**

- FR-RPT-017: a financial roll-up by operating group sums to the fleet
  total, and tags never appear in one. TYRE-292 builds the roll-up and its
  proof.
- FR-VEH-040 and FR-VEH-041: a unit has at most one group, which is what
  makes the sum hold, and tags are many to many, which is why they stay out.
- FR-VAL-010 to FR-VAL-013: the levels the estate is aggregated at, the two
  money sides reported apart, the tyres not on a unit, and the provenance
  counts on every aggregate. The new level carries all of them unchanged.
- FR-CFG-030 to FR-CFG-032: tread bands are classified by lower bound,
  half-open, and a band's shown upper bound is presentation. TYRE-270 makes
  the database's label say that.
- FR-INS-021: tread is captured to one decimal place, which is how a tyre
  comes to sit between two whole-millimetre labels.
- FR-RPT-022 and FR-ANL-024: the tread distribution that relays the label.
- NFR-PRO-002: a figure is not shown under words that misstate it.
- Rules 1, 2 and 5 of CLAUDE.md.

**An SRS change is proposed, and the owner has said yes (U281).** One errata
row is prepared in `docs/HANDOFF_srs_errata_TYRE-292_2026-12-08.md` for the
owner's SRS Cowork agent: FR-CFG-032's "displayed as" text takes the new
wording. FR-CFG-030 already says the shown upper bound comes from the next
band's lower bound, so it stands as written.

## Intent

Two database facts are wrong or missing, and one migration carries both.

`app.v_estate_valuation` rolls the tyre estate up by vehicle, depot, size,
brand and pattern, and for the whole tenant
(`db/migrations/000049_estate_total_null.up.sql:10-38`). It has no level for
a unit's operating group, so FR-RPT-017's invariant is neither built nor
testable. Since TYRE-109 a unit's group can be set from the app, so the
column the roll-up needs now has a writer.

`app.tread_band_list` takes a band's upper bound from the next band's lower
bound and its label from the configured pair's own second number
(`db/migrations/000007_single_inspection_analytics.up.sql:32-42`). With the
seeded bands the first band holds every tread from 0 up to just under 5 mm
and is labelled "0-4mm", so a tyre at 4.5 mm is counted under a label that
excludes it. The dashboard already avoids the label and writes its own from
the bounds (U40, `web/src/domain/vocabulary.ts:250-258`); the database label
is still relayed on the wire and still wrong for any later reader, such as
an export. The owner decided on 24 Sep 2026 that the bounds are right and
the label changes (U66).

So migration 000073 adds an `OPERATING_GROUP` level to the estate view and
makes the band label describe the band's real interval. A suite section
proves the groups sum to the fleet total with more than one group planted,
and that tags change nothing.

## The owner's answers (8 Dec 2026)

Put as two questions with a recommendation each; the owner took both as
recommended. Recorded on TYRE-292 and TYRE-270 as U280 (the product answers)
and U281 (the SRS change).

1. **The label's wording.** The dashboard's: "0 to under 5 mm", "5 to under
   8 mm", and "14 mm and over" for the open band. FR-CFG-032's "displayed
   as" text changes to match.
2. **How far the roll-up goes.** The database only, as TYRE-292's definition
   of done says. `GET /api/valuation/estate` does not serve the new level in
   this pull request. It gains it with the first screen that reads it.

Earlier rulings this design rests on:

- U66 (TYRE-270 comment 13143): relabel from the bounds. The counts and the
  Appendix J figures stay as they are.
- U147, B25 (TYRE-292 comment 13934): the block on TYRE-109 is dropped;
  units with no group show as a row of their own, told apart from the fleet
  total by the level column, so the groups always sum to the total.
- U40 (the B7 spec, `docs/superpowers/specs/2026-09-10-b7-analytics-dashboard-design.md:124`):
  the dashboard labels a band from its bounds.

## Goals

- `app.v_estate_valuation` has a seventh level, `OPERATING_GROUP`, one row
  per group that has a tyre on one of its units and one row for every tyre
  in no group, each split by location class as every other level is.
- A `db/tests` section plants more than one group and proves that, for
  every location class, the group rows' counts and money sum to the
  tenant row's, to the cent.
- The same section proves tags never reach the roll-up.
- `app.tread_band_list`'s label is written from the band's lower bound and
  the next band's lower bound, in the dashboard's words.
- The suite pins all five labels of the seeded configuration beside their
  bounds.
- Every existing pin holds: the fifteen Appendix E valuations, the estate's
  per-vehicle and tenant totals, the band counts, and Appendix J's 19, 11
  and 9.

## Non-goals

- The new level on `GET /api/valuation/estate` or any other route (U280).
  `estateLevels` and `loadEstate` keep their six levels
  (`api/internal/httpapi/valuation.go:191-198`).
- A screen, report or export that shows the group roll-up (TYRE-320), and
  the dashboard's group filter (TYRE-366).
- A group roll-up at a past date. A unit's group has no dated history, and
  the view is the register today.
- A group column on `app.tyre_valuation_asof` or `app.v_tyre_valuation`
  (Approaches, B).
- A group level on any other aggregate view: tread summary, tread
  distribution, casing value at risk, exceptions.
- A change to how a band is classified, to the bounds, to the band counts,
  or to the stored shape of `tread_bands`. The pairs stay
  `[[0,4],[5,7],...]` (`db/seeds/seed_policy.py:59`); after this change no
  SQL reads a pair's second number.
- A change to what the dashboard renders. It keeps writing a band's words
  from its bounds in `vocabulary.ts`, because that file is where wire codes
  become words (`web/CLAUDE.md`, The design system).
- A refusal or a separate row for an inactive group. A unit can still point
  at one, its tyres still have a value, and money that left the roll-up
  would break the sum.
- Inflation bands. They are keyed by name, not labelled from bounds
  (TYRE-271).

## Anti-goals

- A second implementation of any valuation arithmetic. The view sums what
  `app.v_tyre_valuation` already computed; nothing recomputes a tread or
  casing value (CLAUDE.md, Where logic belongs; rule 2).
- A changed figure on any existing row of the view. The six existing levels
  return what they return today, row for row.
- A label built from a constant. Every number in a label comes from the
  tenant's configured bounds (rule 5).
- A tag in the view. It joins neither `app.vehicle_tag` nor
  `app.vehicle_tag_map`, at any level.
- A weakened test. Two assertions change because they pin the defect
  (D5); none is loosened to pass.

## Constraints

- Rule 1. The view stays `security_invoker = true`. `CREATE OR REPLACE VIEW`
  resets every option it does not carry, so the statement restates it, as
  000049 does (`000049_estate_total_null.up.sql:8-10`). Check 8b fails the
  build otherwise. The two tables the view newly joins, `app.vehicle` and
  `app.operating_group`, both carry tenant RLS, and the joins name
  `tenant_id` as well as the id.
- Rule 2. Every money column stays `numeric` and is summed in SQL. No Go or
  TypeScript touches a figure.
- `CREATE OR REPLACE VIEW` must return the same columns, in the same order,
  with the same names and types (https://www.postgresql.org/docs/16/sql-createview.html).
  The level is a new value in the existing `level` column and the group's
  name rides in the existing `key_name`, so no column is added.
- `CREATE OR REPLACE FUNCTION` must keep `app.tread_band_list`'s argument
  and result types (https://www.postgresql.org/docs/16/sql-createfunction.html).
  Only its body changes, so `app.v_tread_distribution`, built over it, is
  not recreated.
- `app.tread_band_list` stays `LANGUAGE sql IMMUTABLE` with no `SET` clause,
  so the planner still inlines it (`db/CLAUDE.md`, Adding a function; check
  8d).
- Schema changes are a new migration pair, 000073. The down file restores
  000049's view text and 000007's function body exactly and retires nothing
  else (`db/CLAUDE.md`, Schema changes are migrations).
- The migration round-trip proofs cover the new pair as they cover 000067 to
  000072: `make db-provision-test`'s stand-in run and the catalogue files
  under `db/tests/migration/` (`db/CLAUDE.md`, Seeds).
- `make db-test` runs as `app_login`. The new section plants and reads as
  that role, inside a transaction it rolls back, because `DELETE` is revoked
  on groups and tags (`000018_delete_revoke_dr014a.up.sql:64-66`).
  *Rider, 8 Dec 2026 (red team round 1): on groups and tag names. 000035
  granted `DELETE` on `app.vehicle_tag_map` again
  (`000035_vehicle_status_and_audit.up.sql:182`), so a tag link could be
  deleted; the rollback is still what removes the groups and tag names.*
- The golden fixture keeps no operating group (`api/internal/httpapi/scope.go:13-14`).
  The section plants its own.
- The API's drift guard compares `loadEstate` to the view for six named
  levels (`api/internal/httpapi/valuation_test.go:340`), so a seventh level
  in the view does not break it and is not compared by it.

## Approaches

**The group level.**

- **A. Join the group inside `app.v_estate_valuation` (chosen).** The view
  reads `app.v_tyre_valuation`, which carries each tyre's `vehicle_id`. A
  left join to `app.vehicle` and on to `app.operating_group` gives the
  group, and one more grouping set gives the level. One statement computes
  the group rows and the tenant row from the same source rows with the same
  SELECT list, which is the strongest form the sum invariant can take.
- **B. Add group columns to `app.tyre_valuation_asof`.** Rejected. It
  changes the result type of the one valuation implementation, which means
  dropping and recreating it and everything built on it, to carry a column
  no as-at reader may use: a group has no history, so a past date would
  report today's groups (U280 keeps the roll-up out of the as-at endpoint
  for that reason among others).
- **C. A separate view for the group roll-up.** Rejected. Its SELECT list
  would be a copy of the estate view's, free to drift, and TYRE-292's
  definition of done names the estate view's grouping sets.

**The label.**

- **A. Rewrite the label expression in `app.tread_band_list` (chosen).** The
  function is the one place bands are derived from configuration; every
  reader gets the corrected label with no other change.
- **B. Build the label in `app.v_tread_distribution`.** Rejected: a second
  reader of the function would still get the wrong label.
- **C. Drop the label column.** Rejected: `bandLabel` is on the wire
  (`api/internal/httpapi/analytics.go:31`), and a database-side label is
  what an export will print.

## The design

### D1. The group level in `app.v_estate_valuation`

Migration 000073 replaces the view in place. Its source becomes
`app.v_tyre_valuation` left-joined to `app.vehicle` on the tyre's
`vehicle_id` and tenant, and left-joined from there to `app.operating_group`
on the unit's `operating_group_id` and tenant. The grouping sets gain one
set over the group's id and name together; grouping by the id is what
TYRE-292's definition of done asks for, and the name rides with it for
`key_name`. The `level` CASE gains `OPERATING_GROUP`, read from `GROUPING()`
of the group id as the other levels are read, and `key_name`'s COALESCE
gains the group's name. `ROLLUP(state)` is unchanged, so the level has an
`ALL` row and one row per location class for each key.

The row for tyres in no group is the level's row with a NULL `key_name`.
It holds two kinds of tyre: one on a unit that has no group, and one on no
unit at all (in stock, at the retreader, at the breakdown supplier). Both
must be somewhere in the level or it cannot sum to the tenant row
(FR-RPT-017, FR-VAL-012), and the location class already tells a fitted
tyre from a stocked one. This is the shape every existing level already
has: a tyre with no depot is the `DEPOT` level's NULL-key row, and a
stocked tyre is the `VEHICLE` level's. The words "No operating group" are
for the screen that first shows the row; the view emits no English text,
which also keeps a tenant's own group of that name distinct.

The WHERE clause, the SELECT list's eleven aggregate columns (the tyre
count, seven provenance counts and three money columns) and the existing
grouping sets are restated unchanged.

### D2. The band label in `app.tread_band_list`

Migration 000073 replaces the function's body. Ordinal, lower bound and
exclusive upper bound are computed as today. The label becomes:

- for a band with a next band: `<lower> to under <next lower> mm`;
- for the last band: `<lower> mm and over`.

Each number is the bound with trailing zeros removed (`trim_scale`), so a
configured 5 or 5.0 reads "5" and 4.5 reads "4.5". That matches the
dashboard's `formatBound` for whole and half millimetres
(`web/src/domain/vocabulary.ts:244-258`), so the database label and the
rendered label are the same string for the seeded bands: "0 to under 5 mm",
"5 to under 8 mm", "8 to under 11 mm", "11 to under 14 mm", "14 mm and
over".

The function no longer reads a pair's second element. It still reads each
pair's first element by position, so the stored configuration is untouched.

### D3. What follows in the rest of the repo

No behaviour changes outside the migration, but lines that describe the old
behaviour become false and are corrected in this pull request
(`docs/how-work-runs.md`, Which bugs a branch fixes: a comment the code
proves false is a bug on the path):

- `db/seeds/provision_tenant.py:238-244` says the label is built from the
  stored upper bound. The check it explains stays as it is: a provisioning
  file whose stated upper bound falls outside its band still misdescribes
  the band to whoever reads the file. Its comment says that instead. The
  comment at `:218-219` says the function casts both bounds; after 000073
  it reads the first only.
- `api/internal/httpapi/valuation_test.go:280-282` says the drift guard
  covers every level of the view. It covers the six the endpoint serves.
- *Rider, 8 Dec 2026 (red team round 1, lead's ruling): the next item names
  `web/src/api/dashboard.ts:110-111` in error. That comment cites U40 and
  the view module, not TYRE-270's defect, and stays true, so it is not
  reworded. `api/internal/httpapi/valuation.go:201` joins the list: it
  names 000049 as the view's migration, which 000073 becomes.*
- `web/src/domain/vocabulary.ts:251-253`, `web/src/api/dashboard.ts:110-111`,
  `web/src/ui/BandChart.tsx:10` and `web/CLAUDE.md` (the vocabulary bullet)
  give TYRE-270's defect as the reason the dashboard does not render
  `bandLabel`. The reason that stands is the vocabulary rule. Each line is
  reworded to it.
- `api/internal/httpapi/valuation.go:190` says `estateLevels` are the
  view's. After 000073 they are the six the endpoint serves; the comment
  names the seventh as the view's alone (U280).
- `db/tests/004_tests.sql:1308-1311` and `:1348` name "the 0-4mm band".
- `web/src/test/fixtures.ts:446` and `:482` carry the old labels as wire
  samples. They follow the wire, unless a test needs a `bandLabel` that
  differs from the bounds' words to prove it is not rendered
  (`web/src/dashboard/DashboardPanels.test.tsx:146`); the builder keeps
  that proof meaningful.
- `db/CLAUDE.md` and `api/CLAUDE.md` gain what a later session needs: the
  estate view's group level and that no route serves it, and the round-trip
  range that now ends at 000073.

### D4. The roll-up's proof

A new section in `db/tests/004_tests.sql`, run as `app_login` bound to the
BAC fixture tenant, in a transaction it rolls back. It plants two operating
groups, puts one fixture unit in each and leaves the third in none, and
plants one valued tyre in stock, so the NULL-key row holds both kinds of
tyre D1 names. It asserts:

- **The sum.** For every location class the view returns, including `ALL`,
  the `OPERATING_GROUP` rows' `tyre_count`, the seven provenance counts,
  `tread_value`, `casing_value` and `total_value` each sum to the `TENANT`
  row's value for that class. A money column that is NULL on a row adds
  nothing, and where the tenant row's is NULL every group row's is too.
- **The figures.** Each group row's tread value is its unit's pinned
  per-vehicle figure (`004_tests.sql:879-883`), and the NULL-key row's is
  the third unit's plus the stocked tyre's, to the cent.
- **The level's keys.** Exactly three keys at the level: the two group
  names and NULL.
- **Tags.** With two tags on a grouped unit and one on the ungrouped unit,
  every row of the view equals the row read before the tags were planted.
  The set of levels the view returns is exactly the seven names. The view
  does not depend on `app.vehicle_tag` or `app.vehicle_tag_map` in the
  catalogue.
- **The other tenant.** Read as the second fixture tenant in the same
  transaction, no row of the view names either planted group.

The existing estate pins are not edited. They filter by level, so the new
level does not reach them.

### D5. The label's proof, and two assertions that change

`db/tests/004_tests.sql:1285-1293` asserts the first band's label is
"0-4mm" and the last is "14mm+". Those two assertions pin the defect
TYRE-270 reports: they hold the label to a range the band does not cover.
They are replaced, not loosened, on the owner's rulings U66 and U280. The
new assertions pin, for the seeded configuration, each of the five bands'
label beside its lower and exclusive upper bound, which is TYRE-270's
"pins the pairing".

A direct call of `app.tread_band_list` with other configurations pins the
edges the seeded bands do not reach: a half-millimetre bound, a bound
written with a trailing zero, and a single open band.

The band counts (`9,6,2,7,2` running and `10,6,2,7,2` with the spare), the
4.5 mm classification test and Appendix J's 19, 11 and 9 are asserted by
the sections that assert them today, unedited apart from the wording in D3.
Their passing is the record that the counts did not move.

### D6. The round trip

000073 joins the migrations the stand-in run takes up, down and up again,
with a catalogue file that shows the view and the function in each state.
The stand-in database holds no tyres, so the view returns no rows there:
the file reads the view's definition, as 000072's catalogue file does, and
calls the function with the seeded bands as a literal. The down state
returns "0-4mm" and a definition without the group level; the up state the
new label and the level.

## Lead's calls

Engineering questions the lead settled, each with its source.

1. **The group is joined in the view, on `vehicle_id`, not added to the
   valuation function.** `app.tyre_valuation_asof` returns `vehicle_id`
   (`db/migrations/000050_definer_tenant_predicate.up.sql:47-56`); changing
   its result type means dropping it and its dependents
   (https://www.postgresql.org/docs/16/sql-createfunction.html).
2. **`CREATE OR REPLACE VIEW`, no new column.** The level and the key fit
   the existing columns (https://www.postgresql.org/docs/16/sql-createview.html;
   `000049_estate_total_null.up.sql:8-18`).
3. **The no-group row is the level's NULL-key row, and it includes tyres on
   no unit.** Every existing level already works so
   (`000049_estate_total_null.up.sql:12-18`), `keyName` is already nullable
   on the wire type (`api/internal/httpapi/valuation.go:175`), and B25 asks
   for the row to be told apart by the level column, which it is.
4. **The grouping set is the group's id and name together.** The definition
   of done names the id; `UNIQUE (tenant_id, name)` makes the name exact
   too (`db/migrations/000012_sponsor_answer_tables.up.sql:21-29`).
5. **An inactive group still rolls up.** Nothing in the POC deactivates a
   group, and TYRE-109 left a unit free to point at one
   (`docs/superpowers/specs/2026-12-08-operating-group-picker-and-tyres-fitted-design.md:115-117`).
6. **`trim_scale` writes the bound.** It removes trailing zeros from a
   numeric and is immutable (https://www.postgresql.org/docs/16/functions-math.html),
   which keeps the function inlinable.
7. **The provisioning check on a band's stated upper bound stays.** The
   pair shape stays (FR-CFG-030 calls the upper presentation), configuration
   rows are written once (`db/CLAUDE.md`, Append-only, 000069), and a file
   that states an upper bound outside its band is still wrong about the band
   (`db/seeds/provision_tenant.py:238-244`,
   `db/seeds/test_provision_tenant.py:250`).
8. **The web renders as it does.** U40 and `web/CLAUDE.md`'s vocabulary
   rule; only comments and fixtures move.
9. **No ADR.** A level added to an existing view under its existing
   pattern, and a label expression, decide no architecture.
10. **One migration pair for both tickets.** U147 put TYRE-270 on
    TYRE-292's migration (TYRE-270 comment 13920).
11. **The round-trip catalogue reads the view's definition, not its rows.**
    From the builder check: the stand-in holds no tyres
    (`db/tests/migration/000072_catalogue.sql` is the pattern;
    `scripts/provision-tenant.test.sh`, step 17, is the list).
12. **The sum proof covers every count column.** From the builder check:
    the view has seven provenance counts
    (`000049_estate_total_null.up.sql:20-32`).

## Left to the builder

- The section's number and place in `004_tests.sql`, and its helper shape.
- Which two fixture units take a group, and the stocked probe tyre's
  figures, so long as the pinned per-vehicle values are what the group rows
  are checked against.
- How the catalogue check for tags is written (`pg_depend` through
  `pg_rewrite`, or the view's column usage).
- Whether the tag planting goes through `app.vehicle_tag_map` directly or
  the path the unit edit uses.
- The catalogue file's exact queries for D6, following 000072's.
- The reworded comments' text, within `docs/comments.md`.
- Whether `db/perf/dashboard.sql:37`, which explains the whole view, needs
  a note. No request path reads the view, so no budget moves.

## After the merge

- The owner's SRS Cowork agent pastes the FR-CFG-032 row from
  `docs/HANDOFF_srs_errata_TYRE-292_2026-12-08.md`.
- Staging takes 000073 at its next release
  (`docs/runbooks/environment-release.md`, Each release). It replaces a
  view and a function in place and writes no row.
