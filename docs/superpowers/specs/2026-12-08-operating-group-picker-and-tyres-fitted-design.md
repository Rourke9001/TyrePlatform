# Design: a unit's operating group, and tyres fitted per unit and fleet (TYRE-109, TYRE-286)

Ticket TYRE-109, found at the B5 slice 2 close-out, with TYRE-286 riding in
the same pull request as the pilot audit paired them (U147, items B24 and
B21; TYRE-109 comments 13911 and 14255, TYRE-286 comment 13929). The run
queue launches them together (`docs/implementation-order.md`, row 13). The
owner's answers of 8 Dec 2026 are under "The owner's answers".

**Requirements touched:**

- FR-VEH-040 and BR-VEH-005: a unit belongs to at most one operating group.
  This ticket gives the membership its screen.
- DR-014: a group is retired by its `active` flag, never deleted.
- FR-AUT-007, FR-AUT-008 and FR-AUT-009: who edits a unit.
- FR-TYR-034 as amended (TYRE-439): onboarding progress as the share of
  expected unit positions with a tyre fitted. TYRE-286 builds it.
- FR-INS-013 as amended (TYRE-439): only the inspection's duration is
  recorded, so the unwritten count column goes.
- FR-VEH-005, FR-VEH-011, FR-VEH-012 and FR-VEH-015: unit statuses, and a
  configuration's positions with its spare positions.
- FR-FIT-001: a fitment is what puts a tyre at a position.
- FR-DSH-011 and FR-RPT-017: the dashboard's operating-group filter and the
  group roll-up. Neither is built here (Non-goals); both wait on this.
- Rules 1, 3 and 5 of CLAUDE.md.

**An SRS change is proposed, and the owner has said yes (U278).** Three
errata rows are prepared in `docs/HANDOFF_srs_errata_TYRE-109_2026-12-08.md`
for the owner's SRS Cowork agent: FR-VEH-040 (in the POC the technical team
loads a tenant's own groups and there is no admin screen), FR-TYR-034 (per
unit and for the fleet, spares included, which units count) and the
section 5.1 inspection entity (it loses `tyres_created`). FR-VEH-040,
FR-TYR-034 and FR-INS-013 are in the POC baseline (Appendix H.1).

## Intent

Two gaps on the same two screens.

A unit's operating group can be written and never seen. The unit edit
already accepts `operatingGroupId` (`api/internal/httpapi/units.go:642`,
`:691`, `:757-759`) and tests cover it, but no read lists a tenant's groups,
so the edit form has no field for it
(`web/src/fleet/unit/UnitEditForm.tsx:204-207` says so) and nobody can set
or clear a group from the app. TYRE-292 (the group roll-up of the estate
valuation) and TYRE-366 (the dashboard's group filter) both need units that
carry a group.

A fleet controller builds the tyre register by receiving tyres and fitting
them to each unit's positions (U143). Nothing tells them how far along they
are. The units list shows a fleet number and a registration
(`web/src/dashboard/VehicleList.tsx:127-131`), and no query counts positions
or fitted tyres per unit.

So this pull request lets a tenant have operating groups and assign units
to them, and shows "Tyres fitted 14 of 18" on each unit with one figure for
the fleet. It also drops `inspection.tyres_created`, a column U143 left with
no writer.

## The owner's answers (8 Dec 2026)

Put as four questions with a recommendation each; the owner took all four
as recommended. Recorded on TYRE-109 as U277 (the product answers) and U278
(the SRS change), comment 14497.

1. **Which units count.** A unit counts toward the figure, and shows one,
   while its status is not `INACTIVE` or `DISPOSED`. `ACTIVE`, `WORKSHOP`,
   `PARKED` and `OUT_OF_SERVICE` all count: a truck in the workshop still
   needs its tyres on record.
2. **What the fleet figure covers.** The units the viewer sees in the list.
   A depot manager or technician gets the figure for their depots' units; a
   controller or org admin gets the whole fleet.
3. **Groups for a tenant that already exists.** A runbook step, one INSERT
   the technical team runs. New tenants get groups from the provisioning
   file (U147, B24). No command and no admin screen.
4. **The SRS rows.** All three, as above.

Defaults stated with the questions, not objected to:

- Anyone who can edit a unit sets its group, as the API allows today
  (`ManageAssets`, `units.go:729`), a depot manager included for a unit in
  their depots.
- The picker lists the tenant's active groups.
- The unit screen shows the group's name to everyone who can open the unit.
- The figures are text: "Tyres fitted 14 of 18".
- A spare position in the unit's configuration counts as expected (B21).
- Everyone who sees the units list sees the figures. They carry no money.

## Goals

- `GET /api/operating-groups` lists the tenant's active groups.
- The unit edit form sets and clears a unit's group, and shows no group
  field for a tenant with no groups.
- The unit screen names the unit's group.
- The provisioning file takes an optional `operating_groups` section, and
  the runbook says how to add a group to a tenant that exists.
- One invoker view gives each counted unit's positions expected and tyres
  fitted; the units list and the unit screen show it per unit, and the list
  shows one figure for the units the viewer sees.
- Migration 000072 drops `inspection.tyres_created`.
- Tests prove a tenant cannot list or assign another tenant's group, and
  cover the figure for a unit with no tyres, some and all.

## Non-goals

- A screen or endpoint that creates, renames or deactivates a group
  (FR-VEH-040's erratum, U278).
- The dashboard's operating-group filter (TYRE-366) and the group roll-up
  of the valuation (TYRE-292). `scope.go` gains no group predicate.
- Threshold policies or inspection schedules by group. Their tables already
  reference a group; nothing here writes them.
- The figure on the dashboard (B21 says the units list and the unit screen
  only), in a report, or by depot or group.
- Time to onboard a vehicle (OI-22 as amended: not measured in the POC).
- A dated history of a unit's group membership. The change is in the audit
  log through `vehicle_audited`, as any unit edit is.
- A refusal for assigning an inactive group by a raw call. Nothing in the
  POC deactivates a group, and the unit's home depot has no such guard
  either (`units.go:754-756` writes `home_depot_id` on the same terms).
- An audit trigger on `app.operating_group`. ADR-0014 attaches a reference
  table's trigger with the first route that writes it
  (`docs/adr/0014-audit-mechanism.md:235-238`), and provisioning is not a
  route, as it is not for `depot`.

## Anti-goals

- Anything in the capture flow. The driver's list keeps its three fields
  (`api/internal/httpapi/httpapi_test.go:402-470` pins them), capture gains
  no new-tyre branch and no screen (TYRE-286's definition of done), and the
  capture entry's bundle does not grow.
- A group shipped as a default. A tenant with no groups sees no group field
  and is never asked for one (FR-VEH-040).
- A figure computed outside SQL. The web and Go never count positions or
  work out a percentage (CLAUDE.md, Where logic belongs; api/CLAUDE.md,
  Analytics reads).
- A change to the shape of `GET /api/vehicles` beyond added fields. Five
  web modules and the production stub read it as an array.

## Constraints

- Rule 1. The new view is `security_invoker = true` and carries
  `tenant_id`; check 8b fails the build otherwise (`db/CLAUDE.md`, Adding a
  view). The group read runs under RLS on `app.operating_group`
  (`db/migrations/000012_sponsor_answer_tables.up.sql:528-541`).
- Another tenant's group can never be assigned: the composite foreign key
  `(tenant_id, operating_group_id)` refuses it as 23503, which the API
  answers as 422 `invalid_submission`
  (`000012:31-33`, `api/internal/httpapi/refusal.go:173`,
  `units_test.go:939-953`). No new guard is added.
- Rule 3. `app.inspection` is history. Dropping a column no row ever held a
  value in rewrites no recorded fact, and the migration proves that before
  it drops (D9). Audit rows that already hold the old row image stay as
  written.
- Rule 5. Which statuses count is the owner's ruling on what "in service"
  means for this figure (U277), written once in the view. It is not a
  threshold, band or rate.
- A migration on `develop` is never edited; 000072 is a new pair, and its
  down file restores what the up found (`db/CLAUDE.md:60-64`,
  `docs/lessons.md` 2026-09-15). The round-trip catalogue file and step 17
  of `scripts/provision-tenant.test.sh` gain 000072.
- Depot scope is `unitSource`'s choice of relation, never a role name
  (`units.go:929-934`, ADR-0006).
- Displayed numbers go through `formatCount` and `formatPct`
  (`web/src/format/numbers.ts:12`, `:33`); copy is sentence case with
  straight quotes; the form uses the Tread `Select`
  (`web/src/ui/Select.tsx`), nothing from `src/ui/legacy/`.
- _Superseded 8 Dec 2026, lead's ruling at planning: the new reads get no
  entry in `web/e2e/productionApi.ts`. `production.spec.ts` opens only `/`,
  `/exceptions` and a driver's capture, never the units list or a unit, and
  the stub answers an unlisted path 404 without failing the spec
  (`web/e2e/productionApi.ts:158-165`, `:199`); `/api/vehicles` has no
  entry either._
- `web/e2e/productionApi.ts` fulfils every API call the production build
  makes, so each new read needs an entry there.

## Approaches

**Where the tyres-fitted figure is worked out.**

1. *A view in SQL, relayed by the API (chosen).* One invoker view,
   `app.v_unit_tyres_fitted`, one row per counted unit. The list and the
   unit read join it, and the fleet figure is `sum()` over the same view in
   one statement, narrowed by `unitSource`. One implementation with suite
   tests, the shape every analytics read here has.
2. *Count in the web from the unit read.* The unit screen already loads
   each position with its fitment. But the list loads no positions, so the
   list would need them for every unit, and the rule would live in
   TypeScript. Rejected: a business rule about tyres goes in SQL.
3. *Count in Go's SQL, per handler.* Two or three copies of the same join
   and status rule. Rejected for the same reason the estate's one Go
   aggregate needs a test pinning it to its view.

**How the list carries the figures.**

1. *Added fields on each row, and one small read for the fleet figure
   (chosen).* `GET /api/vehicles` rows gain two nullable fields;
   `GET /api/onboarding-progress` returns the fleet figure. Nothing that
   reads the list today changes.
2. *Wrap the list in an object with a summary.* One call, but it breaks the
   array every consumer decodes, and the API and the web ship as separate
   artefacts, so an old bundle would meet the new shape. Rejected.
3. *Sum the rows in the browser.* No second read, but the sum and the
   percentage would be TypeScript's. Rejected, as above.

**Where a tenant's groups come from** was the owner's (answer 3, U147 B24):
the provisioning file for a new tenant, a runbook INSERT for one that
exists. A make command like the catalogue's was offered and declined.

## The design

### D1. The group read

`GET /api/operating-groups`, gated on `ViewFleet`, returns the tenant's
active groups as `[{ "id", "name" }]`, ordered by name, an empty array when
there are none. It is `listDepots` without the type filter
(`units.go:583-627`, route at `httpapi.go:107`). RLS scopes it to the
tenant; there is no depot narrowing, since a group is a tenant-wide list as
depots are.

### D2. The unit read names the group

`GET /api/vehicles/{vehicleID}` (and so the PATCH's response, which is the
same read, `units.go:779`) gains `operatingGroupName`, null when the unit
has no group. It is the name of whatever group the unit holds, active or
not. `operatingGroupId` stays as it is.

### D3. The picker

The unit edit form gains an "Operating group" select beside "Home depot",
built the same way (`UnitEditForm.tsx:223-240`):

- Options: "None" (value `""`), then the active groups by name. If the
  unit's current group is not in the list, because it was deactivated, it
  is added as an option under its name with "(inactive)", so saving another
  field never drops it and the person can see what the unit holds.
- The field is rendered when the tenant has at least one active group or
  the unit holds a group. Otherwise nothing is rendered: no label, no empty
  select (B24).
- While the groups load, the field is not rendered, since whether to show
  it is not known yet. If the read fails, a banner with Retry takes its
  place, as the depots' does (`UnitEditForm.tsx:208-221`).
- Submit sends `operatingGroupId` only when it differs from what was
  loaded: the id to set, `""` to clear, the convention the API already has
  (`api/internal/httpapi/request.go:536-548`). `withSaved` folds it into
  the snapshot as `homeDepotId` is folded
  (`UnitEditForm.tsx:50-54`), with the name, so a second save diffs against
  the saved value.
- The comment at `UnitEditForm.tsx:204-207` goes, and `scope.go:13-14`,
  which says no surface assigns a group, is corrected: both are lines this
  change makes false.

The unit screen shows the group's name in the page header's description,
after the configuration name, for every viewer; a unit with no group shows
nothing there.

Who may set a group is unchanged: `ManageAssets`, on a unit in the actor's
scope (`units.go:729`, `:747-763`).

### D4. Groups in the provisioning file

`db/seeds/provision_tenant.py` accepts an optional top-level
`operating_groups`: a list of objects, each with one field, `name`. Absent
or an empty list means the tenant has no groups. A blank name, a name given
twice, an unknown field, or a value that is not a list is refused with a
message naming the path, as `_depots` refuses
(`db/seeds/provision_tenant.py:421-442`). The script inserts one
`app.operating_group` row per name inside its one transaction, and the
count gate checks the table (`row_counts`, `:583-594`). The template file
carries the key as an empty list, so no example group is ever copied into a
tenant. The provisioning tests gain the section: the unit tests, and the
script test's count gate.

### D5. Groups for a tenant that exists

`docs/runbooks/provision-a-tenant.md` gains the `operating_groups` key in
its file-format section and a short section, "Add an operating group to a
tenant that exists": one INSERT into `app.operating_group` naming the
tenant's id and the group's name, run as the owning role the runbook
already connects as, with the read that confirms it. It says a name is
unique within a tenant, that a group is retired by `active = false` and
never deleted (DR-014), and that units keep a retired group until someone
clears it. `db/CLAUDE.md`'s Seeds section names the new key.

_Superseded in part 8 Dec 2026, lead's ruling on red-team finding M7: the
two groups stay, but not "so the picker can be seen locally". `make
db-reset` never loads the demonstration tenant (`db/CLAUDE.md:426-428`); a
freshly loaded demonstration tenant shows the picker, and that is the
reason._

The demonstration tenant's seed (`db/seeds/gen_seed_demo.py`) gains two
groups, so the picker can be seen locally. The golden fixture tenant stays
without groups: its pinned figures do not move, and it is the local case
for "no groups, no field".

### D6. The tyres-fitted view

Migration 000072 creates `app.v_unit_tyres_fitted` with
`security_invoker = true`: one row per unit whose status is not `INACTIVE`
or `DISPOSED`, with

- `tenant_id`, `vehicle_id`;
- `positions_expected`: the number of positions in the unit's axle
  configuration, spare positions included;
- `tyres_fitted`: the number of those positions holding an open fitment on
  this unit (`removed_at IS NULL`, the join `unitByID` uses,
  `units.go:280-282`);
- `pct_fitted`: `app.pct_fitted(tyres_fitted, positions_expected)`.

`app.pct_fitted(fitted bigint, expected bigint) RETURNS int` is an
immutable SQL function, also in 000072: the whole-number percentage,
rounded down, and NULL when `expected` is 0. Rounded down so that 100
appears only when every expected position is fitted. It exists so the
per-unit figure and the fleet figure share one rule.

A seeded spare position counts as expected whether or not a driver has
reported the spare absent; the figure asks whether the register has a tyre
at each position the configuration seeds (B21, FR-INS-066's erratum).

### D7. The reads that carry the figure

- `GET /api/vehicles`: each row gains `tyresFitted` and
  `positionsExpected`, both null for a unit the view does not count. The
  row's struct is its own; the `POST /api/vehicles` response, which shares
  `fleetUnitJSON` today (`units.go:917-921`,
  `api/internal/httpapi/admin.go:164-167`), keeps its present shape.
- `GET /api/vehicles/{vehicleID}`: the same two fields.
- `GET /api/onboarding-progress`, gated on `ViewFleet`: one object,
  `{ "unitCount", "positionsExpected", "tyresFitted", "pctFitted" }`, over
  the view's rows whose unit is in `unitSource(a)`. The sums and
  `app.pct_fitted` over them are columns of one statement; Go relays them.
  With no counted unit in scope the counts are 0 and `pctFitted` is null.

`GET /api/my/vehicles` and the capture context are untouched.

### D8. The screens

- **Units list.** Each row of a counted unit shows "Tyres fitted 14 of 18"
  in the row's trailing slot (`web/src/ui/ListRow.tsx:17`). A unit that is
  not counted shows nothing there. Above the list, beside the unit count,
  one line reads "Tyres fitted 412 of 520 (79%)". It is the figure for
  every unit the viewer sees and does not change when the search box
  narrows the rows. It is not shown when `positionsExpected` is 0. A
  failure of the figure's read never blocks the list: the line is replaced
  by a short notice with a retry.
- **Unit screen.** "Tyres fitted 14 of 18" near the top of the page, from
  the unit read's two fields, not counted from the positions the page
  already holds. Nothing for a unit that is not counted.

The figures are plain text for every viewer of these screens, with no
colour carrying meaning and no progress bar.

### D9. Dropping `inspection.tyres_created`

Migration 000072 drops the column 000011 added
(`db/migrations/000011_sponsor_answer_surgery.up.sql:128-129`). Before the
drop it raises an exception, failing the migration, if any inspection row
holds a value other than 0, so the drop can only remove a column that
recorded nothing. The down file adds the column back as 000011 declared it
(`int NOT NULL DEFAULT 0` with its non-negative check) and drops the view
and the function. Nothing names the column outside 000011: no view,
function, Go, TypeScript, seed or test.

One migration pair carries the view, the function and the drop, since all
three are TYRE-286's and the group work needs no schema change.

### D10. What the tests prove

In the suite (`db/tests/004_tests.sql`, a new section after 87, with its
residue check), as a non-superuser:

- the view is an invoker view carrying `tenant_id` with only the default
  grants (the 87a template);
- a unit with no tyre fitted, one partly fitted and one fully fitted read
  0 of N, k of N and N of N, with `pct_fitted` 0, rounded down, and 100;
- a spare position counts as expected, and a removed fitment stops
  counting;
- an `INACTIVE` and a `DISPOSED` unit have no row; a `WORKSHOP`, a `PARKED`
  and an `OUT_OF_SERVICE` unit each have one;
- `app.pct_fitted` is NULL at 0 expected and 99 at 199 of 200;
- one tenant sees no row of another's in the view or in
  `app.operating_group`, and setting a unit's group to another tenant's is
  refused 23503;
- `app.inspection` has no `tyres_created` column.

In Go, against a real database: the group read is gated on `ViewFleet`,
returns only the caller's tenant's active groups in order (another tenant
planted, as `tyre_catalogue_test.go:87-135` does), and is `[]` for a tenant
with none; the unit read carries the group's name; the list and unit reads
carry the two figures and null for a retired unit; the fleet figure equals
the sum of the list's rows for a tenant-wide actor and for a depot-scoped
one, and is null-percent with nothing in scope. The existing PATCH tests
for setting, clearing and the cross-tenant refusal stand
(`units_test.go:879-969`).

In the web: the form shows no group field with no groups, shows it with
groups, sends the id on a change and `""` on a clear, keeps an inactive
current group as an option, offers Retry when the read fails, and sends
nothing for the group when it has not changed; the list shows the per-unit
text, the fleet line, nothing for a null row, and the notice when the
figure's read fails; the unit screen shows the group's name and the
figure.

## Lead's calls

Engineering questions settled by the lead, each with its source.

1. **The group read is gated on `ViewFleet`.** The two sibling reference
   reads are (`units.go:597`, `tyre_catalogue.go:41-59`), and the unit
   screen, open to `ViewFleet`, now names a group.
2. **The read returns active groups only, by name.** `listDepots` does the
   same for depots (`units.go:600-606`); DR-014 retires by flag.
3. **The response is a bare array of `{id, name}`.** As `depotJSON` is,
   less the type (`units.go:156-160`).
4. **No new cross-tenant guard.** The composite foreign key is the guard
   and is already tested (`000012:31-33`, `units_test.go:939-953`).
5. **No inactive-group refusal.** No path deactivates a group, and the home
   depot column is written on the same terms (`units.go:754-759`).
6. **No audit trigger on `app.operating_group`.**
   `docs/adr/0014-audit-mechanism.md:235-238`: the first route that writes
   a reference table attaches it.
7. **`operating_groups` is a list of objects with a `name`.** The depots
   section's shape (`provision_tenant.py:421-442`), so a later attribute
   does not change the file format.
8. **The figure is a view plus one function.** Business rules about tyres
   go in SQL with a suite test (CLAUDE.md); the pattern for a per-unit
   invoker view is `v_unit_inspection_status`
   (`db/migrations/000045_exception_view.up.sql:635-639`).
9. **The percentage is rounded down, in SQL.** So "100%" is never shown for
   a fleet with a position still empty. One function serves the unit and
   the fleet figure, as api/CLAUDE.md requires every percentage to be a SQL
   column.
10. **The fleet figure is its own read, and the list stays an array.**
    `fetchVehicles` has five consumers besides the list
    (`web/src/api/vehicles.ts:22-24`), and staging deploys the API and the
    web as separate artefacts (ADR-0017).
11. **The fleet figure is narrowed by `unitSource`, not by `?depot=`.** The
    owner's answer 2 is "the units they see", which is the list's own
    relation (`units.go:1008-1011`).
12. **The route is `/api/onboarding-progress`.** Flat, like
    `/fleet-settings` and `/spares` (`httpapi.go:139`, `:152`), and named
    for FR-TYR-034; a path under `/vehicles/` would sit beside
    `/vehicles/{vehicleID}`.
13. **One migration pair, 000072.** The latest on `develop` is 000071.
14. **The drop is guarded by a check that no row is non-zero.** Dropping a
    column does not rewrite the table
    (https://www.postgresql.org/docs/16/sql-altertable.html, DROP COLUMN:
    the column is made invisible, not physically removed), so the cost is a
    brief lock; the guard is what makes the drop provably lossless on
    `app.inspection` (rule 3).
15. **The demonstration seed gets groups and the golden fixture does not.**
    The fixture's pinned figures are the three-way agreement
    (CLAUDE.md, Testing); `scope.go:13-14` records that the fixture has no
    group.
16. **No ADR.** Every part follows a pattern already decided: ADR-0006
    (scope), ADR-0013 (write surface, unchanged here), ADR-0014 (audit).
17. **The per-unit figure joins the row's link name.** `ListRow` renders
    its trailing node inside the row's link (`web/src/ui/ListRow.tsx:17`),
    so a web or browser test that finds a unit's row by its exact link name
    is updated to the new name. Raised by the builder check.
18. **The round-trip catalogue for 000072 does not compare column order on
    `app.inspection`.** The down file's restored column lands last, not
    where 000011 put it; the catalogue files for 000068 to 000070 show the
    convention (`db/tests/migration/`). Raised by the builder check.

## Left to the builder

- Names of handlers, files, CSS classes, test names and the suite
  section's number and letters.
- The exact wording of refusals in `provision_tenant.py`, in its existing
  voice.
- The two demonstration group names.
- Where on the unit screen the figure sits, within "near the top of the
  page", and the markup of the list's fleet line.
- Query keys and cache invalidation in the web: a save that changes a group
  refreshes the unit; a fit or a removal already invalidates the unit read,
  and should refresh the list's figures the same way.
- Whether `docs/architecture.md` needs a line for the two reads, following
  what it already lists.

## After the merge

- Staging runs 000072 at its next release
  (`docs/runbooks/environment-release.md`, Each release). Production takes
  it at its next promotion, after the migrations it already owes.
- The owner's SRS Cowork agent pastes the three errata rows from
  `docs/HANDOFF_srs_errata_TYRE-109_2026-12-08.md`.
- To see the picker on staging, the Sandbox Fleet needs a group: the
  runbook step of D5. Optional, and not part of either ticket's definition
  of done.
