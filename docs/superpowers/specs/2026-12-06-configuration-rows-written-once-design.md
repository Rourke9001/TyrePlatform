# Design: configuration and target pressure rows written once (TYRE-432)

- **Date:** 2026-12-06
- **Ticket:** TYRE-432, under run queue row 10
  (`docs/implementation-order.md`). It folds in TYRE-425 (Done), whose
  unique guards and fixture moves ride here (TYRE-432 comment 13987, A6).
- **Decisions it rests on:** U267 and U268 (owner, 6 Dec 2026, TYRE-432
  comment 14467), recorded below under "The owner's answers". Also U69, U70
  and U131, which ruled the same questions for `app.threshold_policy`
  (`docs/superpowers/specs/2026-10-14-threshold-policy-integrity-design.md`).
- **Requirements:** FR-CFG-051, FR-VAL-020, FR-CFG-013, FR-CFG-025, and SRS
  §5.1 `configuration` and `target_pressure` as U267 amends them, with the
  errata E1 sentinel. FR-VAL-006 and Appendix J are the gate that must not
  move.
- **Precedent:** migration 000054 and suite section 70.

## Intent

Provisioning writes every tenant's `app.configuration` and
`app.target_pressure` baseline rows at `effective_from = -infinity`
(TYRE-374), so one row governs every past date. Three things let that past
change after it was judged:

1. `app_rw` holds UPDATE on both tables. Editing a baseline row in place
   changes the figure in force at every past instant, and no row records
   what was in force before.
2. Nothing is unique on a scope and an instant, so two rows at one
   `effective_from` resolve by heap order.
3. Nothing refuses an INSERT dated in the past, which moves past as-at
   results with no UPDATE at all.

No route writes either table. A platform admin makes a later change by
hand, and UPDATE is the natural statement to type. BAC's tenant is not
provisioned yet, so the rule is cheap now and expensive after
(`docs/implementation-order.md`, Two ordering rules).

## Goals

- A row of either table is written once. No role edits one.
- No row is dated before the transaction that writes it, except a first
  baseline row at `-infinity`.
- Two rows of one scope cannot share an `effective_from`.
- Every pinned figure stays where it is: Appendix E 15/15 to the cent,
  Appendix J 19/11/9.
- Provisioning, the fixture seeds and `make db-provision-test` keep working,
  writing first rows only.

## Non-goals

- **A route or function that writes these tables.** TYRE-58 builds
  configuration editing. It must write new rows.
- **A DELETE guard.** `app_rw` has had no DELETE on either table since
  000018, and a tenant's deletion cascades through both (DR-014), so a
  trigger that refused DELETE would break it.
- **The window between a writer's BEGIN and its COMMIT.** U131 accepted it
  for policy rows, and `db/CLAUDE.md` says what closes it and when.
- **An audit trigger on `target_pressure`.** A row written once is its own
  creation entry (the FR-AUD-001 erratum). `configuration_audited` (000056)
  stays as it is.
- **Undoing a mistaken row.** A later row supersedes it, and the interval
  it governed stays in history, as U69 accepted for thresholds.
- **`app.threshold_policy`.** Nothing in 000054 changes.
- **The readers.** `app.config_for`, `app.target_pressure_for` and every
  inline read keep their predicates.

## Anti-goals

- A test weakened to pass. A probe keeps its assertion or moves whole.
- The seed load or provisioning made to pass by disabling a trigger.
- The rule restated in Go. It lives in SQL with tests in `db/tests/`.
- A migration already on `develop` edited. The change is one new pair.

## Constraints

- **The readers are exclusive.** `app.config_for` and
  `app.target_pressure_for` read `effective_from < p_before` (000007:19,
  000045:91). A row dated `now()` is not seen by a read at `now()` in the
  same transaction. This decides how each existing probe is restated
  (section 3).
- **A trigger binds every role.** The fixture seeds load as `postgres` and
  date both tables `2024-01-01` (`gen_seed_configurations.py:33`, `:98`).
  A not-backdated trigger refuses that load.
- **A size row outranks a class row.** `app.target_pressure_for` orders by
  size, then class, then `effective_from` (000045:92). The readers that
  judge a past inspection pass both the tyre's size and the position's
  class (000045:124, 000045:257, 000065:91).
- **Trigger functions run with invoker rights and pin `search_path`**
  (`db/CLAUDE.md`, Adding a function). Section 67 holds the rule for who
  may execute a new function.
- **`make db-test` runs as `app_login`.** What only a superuser can stage
  goes in `db/tests/005_privileged.sql`, probed after `SET LOCAL ROLE`.

## Approaches

1. **The 000054 pattern on each table, with U268's first-row rule for
   pressure targets. Chosen.** A revoke, two triggers and a unique
   constraint per table. The owner has already ruled each piece for
   `threshold_policy`, the suite has a section shaped for it, and a reader
   of one table's guards can read the others.
2. **One generic trigger function for all three tables, with
   `threshold_policy` moved onto it.** It saves two functions and reopens a
   merged mechanism that section 70 pins. The scopes differ per table, so
   the function would branch on the table name anyway. Rejected.
3. **Writes through a definer function, with INSERT revoked too**, as trips
   are written (ADR-0024). Nothing but provisioning, the seeds and a
   migration writes these tables, and all three run as the owning role, so
   the function would guard no caller that exists. TYRE-58 can add one with
   its route. Rejected for now.

## The design

Everything ships in one migration pair, 000069, a new suite section, new
sections in `005_privileged.sql`, and the seed and fixture changes those
guards force.

### 1. Schema: migration 000069

**No ties (TYRE-425).**

- `ALTER TABLE app.configuration ADD CONSTRAINT
  configuration_one_row_per_instant UNIQUE NULLS NOT DISTINCT (tenant_id,
  key, effective_from)`.
- `ALTER TABLE app.target_pressure ADD CONSTRAINT
  target_pressure_one_row_per_instant UNIQUE NULLS NOT DISTINCT (tenant_id,
  size_id, axle_class, effective_from)`.

`size_id` and `axle_class` are nullable, and a NULL in either is a scope of
its own, which is why NULLS NOT DISTINCT is needed there. All three
`configuration` columns are NOT NULL, so the clause changes nothing on that
table; it is kept so the two constraints read alike. Both lookup indexes
stay. The migration does no tie check of its own. If a tie exists the ALTER
fails and names the duplicated key, and which of two tied rows was in force
is not something a migration can decide (Deployment).

**Written once.**

- `REVOKE UPDATE ON app.configuration, app.target_pressure FROM app_rw`.
  Both come off check 4's UPDATE allow-list in `db/tests/004_tests.sql`.
- A `BEFORE UPDATE ... FOR EACH ROW` trigger on each table,
  `configuration_written_once` and `target_pressure_written_once`, refuses
  every UPDATE with SQLSTATE `TY023`. The grant stops `app_rw`. The trigger
  stops the owning role and a superuser, which no grant binds.
- The 000017 stamp triggers and the audit columns stay, unreachable, as
  000054 left `threshold_policy`'s.

**No back-dating.** A `BEFORE INSERT ... FOR EACH ROW` trigger on each
table, `configuration_not_backdated` and `target_pressure_not_backdated`,
raises `TY023` when `NEW.effective_from < now()`. There is no tolerance.
`now()` is the transaction's start, so a row taking `DEFAULT now()` passes,
and so does any later instant. One earlier instant is allowed, `-infinity`,
under a first-row rule that differs per table.

- **`configuration`.** `-infinity` is admitted when the tenant has no row
  for `NEW.key`. Keys do not outrank one another, so a key's first row
  changes only reads that had no value. This is how 000067 gave existing
  tenants `removal_reason_labels`, and how a later migration ships a new
  key's baseline.
- **`target_pressure` (U268).** `-infinity` is admitted only when no
  existing row of the tenant overlaps the new row. Row `p` overlaps `NEW`
  when both hold:
  - `p.size_id IS NULL OR NEW.size_id IS NULL OR p.size_id = NEW.size_id`
  - `p.axle_class IS NULL OR NEW.axle_class IS NULL OR p.axle_class =
    NEW.axle_class`

  Two rows overlap exactly when some tyre at some position could resolve to
  either, so the rule says a baseline may be planted only where nothing
  answers yet. The ticket's exact-scope rule would admit a size's first row
  at `-infinity` over a tenant's class baselines, and that row would take
  over every past judgement for the size. 000054 notes its own exact-scope
  rule is safe only while no as-at reader names a class (000054:69-71).
  Provisioning's four class rows differ in class and pass. After them every
  new target for the tenant is dated `now()` or later.

Both exists checks name `NEW.tenant_id` in their text, since the seeds and
provisioning run as roles row security does not bind. Both race under READ
COMMITTED exactly as 000054's does: two sessions planting one empty scope
at once can both pass. That is accepted for the same reason. No route
writes either table, provisioning writes a tenant's baselines once in the
transaction that creates the tenant, and two identical baselines still
collide on the unique constraint.

**TY023 is reused.** It already means a policy row edited or back-dated
(`api/internal/httpapi/refusal_codes.json:313-322`), no route reaches it,
and this is the same rule on the two sibling tables. Its `meaning` widens
to name all three tables, its `note` to say no route writes any of them,
and its `raisedBy` gains the new trigger functions. Each message names its
table, says what to do instead (a new row dated now or later), and cites
FR-CFG-051.

### 2. Tests

**A new suite section, as `app_login`.** Each part goes red when the piece
it pins is reverted.

- **a.** An UPDATE of a `configuration` row and of a `target_pressure` row
  is refused with 42501.
- **b.** Two `configuration` rows at one `(tenant, key, instant)` are
  refused with 23505. Two `target_pressure` rows with a NULL size, one
  class and one instant are refused with 23505, which proves NULLS NOT
  DISTINCT. Control: the same instant in another class is accepted.
- **c.** On each table, `now() - interval '1 microsecond'` is refused with
  TY023; `now()` and a future instant are accepted.
- **d.** `configuration` at `-infinity`: refused for a key BAC holds,
  accepted for a key it does not.
- **e.** `target_pressure` at `-infinity` in BAC, which holds the four
  class rows: a size-only row, a size-and-class row and a tenant-wide row
  are each refused with TY023.
- **f.** Prospective only, the hazard reversed. A size row for a size a
  fixture tyre carries is inserted at `now()`.
  `app.target_pressure_for` at a fixed past instant still returns BAC's
  class row, and at an instant after `now()` returns the new row.
- **g.** Catalogue: both constraints exist, the four triggers are enabled,
  and neither table is on check 4's allow-list.

**`db/tests/005_privileged.sql`, as `postgres`.**

- The written-once triggers refuse a superuser UPDATE on each table with
  TY023, and the not-backdated triggers refuse a superuser's past-dated
  INSERT. These are the halves that bind the owning role.
- U268's truth table on a tenant planted for the probe, with the inserts
  run after `SET LOCAL ROLE app_login`. From no rows: `(size A, STEER)` at
  `-infinity` is accepted, then `(size B, STEER)` and `(size A, DRIVE)` are
  accepted, since neither overlaps what is there. `(NULL, STEER)`,
  `(size A, NULL)` and `(NULL, NULL)` are each refused.
- Each first-row check names its tenant. This part runs as `postgres`,
  with no role set, because under `app_login` row security hides the other
  tenant's rows and the probe could not fail. With a second planted tenant
  holding a key and a class row, the first tenant's `-infinity` row for the
  same key, and for the same class, is accepted.
- The "no minimum distance policy" probe at `004_tests.sql:1908-1925`
  moves here. Its transaction deletes BAC's `wear_rate_min_distance_km`
  rows as `postgres`, then `SET LOCAL ROLE app_login` and runs the probe
  under RLS, and rolls back. Once rows are written once, an unconfigured
  key is unreachable for a configured tenant, so only a superuser can
  stage it. The assertion and its count stay.

### 3. Existing probes, seeds and fixtures

**The fixture seeds move to `-infinity`.** `gen_seed_configurations.py`
dates both inserts `-infinity`, as `provision_tenant.py:618-633` already
does. The fixture tenants and the demo tenant follow, since both write
through `baseline_lines`; the volume generator writes neither table. The
generated SQL is regenerated, never edited. Suite
comments that say the seeded rows start in 2024 (`004_tests.sql:1031`,
`:16828`) are corrected. The pins are expected to hold, because the
fixture's captures are all later than 2024; the suite is the proof, and a
pin that moves is a stop for the lead, not a number to update.

**Section 72b** keeps the INSERT half of its `configuration` audit probe
and drops the UPDATE half (`004_tests.sql:11958-11963`), which the grant
now refuses. `threshold_policy` has only an INSERT probe there for the
same reason.

**Every probe that plants a past-dated row** in either table is restated
by the first of these that keeps its meaning. The plan lists each site
with its choice. The sites found on 6 Dec are `004_tests.sql:1335`,
`:1880`, `:2892`, `:3539`, `:3649`, `:7847`, `:9212`, `:9537`, `:9562`,
`:14699` and `:15238`.

1. `-infinity`, where the tenant has nothing the row overlaps.
2. `now()`, where the reader under test sees a row dated `now()`, or takes
   an instant that can be set after it.
3. A move to `005_privileged.sql`: the trigger is disabled inside the
   probe's rolled-back transaction, re-enabled before the probe runs, and
   the probe runs after `SET LOCAL ROLE app_login`, as P8 does for
   `threshold_policy` (`005_privileged.sql:448-463`). The probe keeps its
   assertions. It no longer runs in `make db-test`; `make test` and CI
   still run it.

**Go fixtures** (`api/internal/httpapi/*_test.go`). A fresh tenant's first
row in a scope is dated `-infinity`, replacing `now() - interval ...` at
`httpapi_test.go:254`, `:273`, `:1099`, `:1122`,
`inspection_reads_test.go:68`, `units_test.go:85` and `:251`. A test that
stacks rows in one scope dates the first `-infinity` and each later one
`now()` or later: `plantBranding`'s three rows (`httpapi_test.go:543-545`),
the two `due_inspection_blocks_trip` rows (`trips_test.go:449`, `:460`),
and the `tread_bands` row at `analytics_test.go:128`, which lands on a
tenant `plantDepotFixture` has already given that key
(`httpapi_test.go:1108`). The request under test reads in a later
transaction, so a row dated `now()` is in force for it. Each test keeps
what it asserts.

**Unchanged.** `provision_tenant.py` and
`scripts/provision-tenant.test.sh` write first rows at `-infinity` and
need no edit. `db/tests/migration/000067_before.sql` runs before 000069
exists.

### 4. Down file

The down file restores state, proved by the catalogue: both constraints,
the four triggers and their functions go, and UPDATE is granted to
`app_rw` on both tables again. It retires nothing 000069 did not create.
Seeded rows keep their `-infinity` dates, which the older schema accepts.

### 5. Docs

- `db/CLAUDE.md`, Append-only: both tables are written once and never
  back-dated, citing 000069, with each table's first-row rule and U268.
  Its paragraph on `005_privileged.sql` names the new sections.
- `docs/runbooks/provision-a-tenant.md`: a short section on changing a
  policy figure after provisioning. A change is a new row taking `DEFAULT
  now()` or a later date, in a transaction that does nothing else and
  commits at once (U131). It is never an UPDATE and never `-infinity`.
  The section covers all three tables.
- Any other doc or comment line the change makes false is corrected in
  the same branch.

## Deployment

The owner's usual staging migrate applies 000069
(`docs/runbooks/environment-release.md`, Each release). No tie is expected
on staging or production: provisioning writes one row per key and per
class under a count gate, 000067's insert is guarded by NOT EXISTS, the
demonstration load writes one row per key, and no route writes either
table. If a hand-written tie does exist, the migrate fails on the ALTER
and names it, and the runbook's rule for a failed migration applies. Rows
already dated in the past stay as they are; the triggers judge new writes
only.

## How we will know it worked

- The new suite section and the new `005_privileged.sql` sections pass,
  and each goes red when its guard is reverted.
- Check 4 passes with both tables off the allow-list.
- Appendix E stays 15/15 to the cent and Appendix J stays 19/11/9.
- `make db-provision-test` exits 0 with provisioning unchanged.
- `make check` exits 0.

## Left to the builder

- Function names, message wording, and whether the two written-once
  triggers share one function.
- The suite section's number and the `005_privileged.sql` section numbers.
- Each past-dated probe's choice among the three restatements, listed in
  the plan before any is touched.
- Who may execute the new trigger functions, by `db/CLAUDE.md` and
  section 67.
- Whether the UPDATE grant being restored by the down file is table-level
  or column-level, read from the catalogue before 000069.

## The SRS rows

`docs/HANDOFF_srs_errata_TYRE-432_2026-12-06.md` carries two rows for the
owner's SRS Cowork agent, pasted after the merge (U267): the §5.1
`configuration` and `target_pressure` entries, and FR-CFG-013's
precedence. TYRE-432 does not close while the SRS contradicts it.

## The owner's answers (6 Dec 2026)

| # | Question | Answer |
|---|---|---|
| U267 | The SRS states written-once and the `-infinity` baseline for `threshold_policy` only | Amend it. §5.1 `configuration` and `target_pressure` gain the rule; `target_pressure` gains its two over-pressure columns; FR-CFG-013 gains the size-over-class precedence the resolver has always used |
| U268 | When may a pressure target be dated `-infinity` | Only when no existing row of the tenant overlaps it. `configuration` keeps the ticket's rule, a key's first row |

## Lead's calls

1. **TY023 is reused, not a new code.** One rule, three sibling tables,
   and no route reaches it (`refusal_codes.json:313-322`).
2. **The seeds move to `-infinity` rather than load around the trigger.**
   A trigger that binds every role is the point of it (000054:44-46), and
   `-infinity` is what provisioning writes (`provision_tenant.py:618-633`).
3. **No tie check in the migration.** The ALTER's own error names the
   duplicated key, and the runbook already rules that a failed migration
   is the owner's to recover (`environment-release.md:1232-1234`).
4. **`configuration`'s constraint says NULLS NOT DISTINCT** although its
   columns are NOT NULL (000001:76-84), as TYRE-432 comment 13987 words it.
5. **The first-row checks race as 000054's does, and that is accepted**
   on its reasoning (000054:73-77).
6. **No DELETE guard** (000018:38, :71; 000001:78).
7. **A runbook section on later changes is in scope.** The ticket names
   the hand-typed UPDATE as the hazard, and the runbook has no line
   telling the operator what to type instead
   (`provision-a-tenant.md`, Policy).
8. **Past-dated probes move to `005_privileged.sql` only as a last
   choice**, in the order section 3 gives, following the TYRE-299 spec's
   rule for the same problem.
9. **The tenant predicate in each first-row check is proved as
   `postgres`**, from the builder check: `app_login` cannot see another
   tenant's rows, so a probe under it passes with the predicate removed
   (`db/CLAUDE.md`, What 005 proves, read the other way round).
10. **`analytics_test.go:128` is a stacked row, dated `now()`**, from the
    builder check (`httpapi_test.go:1108`).
