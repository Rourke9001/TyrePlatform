# Capture's odometer bounds and FR-INS-035's cohort move into SQL

TYRE-509, with TYRE-244's odometer half (comments 14138 to 14151). Owner
ruling U310 (12 Dec 2026) settles the same-day floor, and U311 (12 Dec
2026) the climb base.

## Intent

CLAUDE.md, Architecture: a business rule about tyres goes in SQL with a test
in `db/tests/`. The 11 Dec 2026 architecture audit found two such rules in
`api/internal/httpapi/capture.go`:

1. **The odometer figures capture serves** (`capture.go:197-239`): the last
   reading, FR-INS-033's base, and a 90-day average daily distance for
   FR-INS-020's pre-fill. The 90 days is a Go constant (rule 5). The same
   neighbours are worked out a second time by DR-020's trigger
   (`000021_odometer_configurable_ceiling.up.sql:21-63`) and a third time by
   `app.odometer_fit` (`000079_odometer_import_and_entry.up.sql:252-307`),
   and every odometer defect the design audit of PR #167 traced came from
   those copies drifting (TYRE-244 c14143).
2. **FR-INS-035's fleet cohort** (`capture.go:316-331`): a grouping over
   `app.wear_rate_mm_per_month` that leaves out spares (BR-RPT-007) and
   LIFTING axles (BR-ANL-009), tested only for not being nil
   (`capture_test.go:94`).

After this change, one SQL function decides where an odometer reading may
fall, and DR-020's trigger, the import and manual entry, and the capture read
all ask it. `capture.go` selects and computes nothing.

The three TYRE-244 defects this closes:

- **The tie** (c14138, c14150). The trigger takes its previous reading by
  date alone, so with 100,000 and 200,000 on one day it accepted 150,000 the
  next day.
- **The ceiling's instant** (c14143 bug 4, c14151). The trigger reads
  `odometer_max_daily_km` at the end of the reading's UTC day and capture
  reads it at `now()`. A ceiling row effective later today is applied to this
  morning's reading, which FR-CFG-051 (prospective only) forbids.
- **The copies** (c14140, c14143). The phone's FR-INS-033 base and the
  trigger's `prev` are separate implementations and part wherever they
  differ.

## The change

### D1. `app.odometer_bounds`: one place that knows a unit's neighbours

`app.odometer_bounds(p_tenant uuid, p_vehicle uuid, p_day date, p_file jsonb DEFAULT '[]')`
returns one row describing where a reading dated `p_day` may fall, over the
unit's timeline with `p_file`'s rows merged in exactly as `odometer_fit`
merges them today (`000079:269-277`):

- **The floor** (FR-INS-032, BR-INS-002): the highest reading dated on or
  before `p_day`, **same day included** (U310), with its day, source and
  file line. A reading below it is refused.
- **The climb base** (DR-020): the highest reading on the latest day before
  `p_day`, with its day, source and line (U311). Under U310 a day's highest
  reading is its latest, so the climb is one interval's travel; measured
  from the day's lowest, a correct reading after a same-day pair is refused
  (red team round 2, I1). This is TYRE-244 c14138's definition of done.
  `odometer_fit`'s lowest-of-day base (`000079:281`) existed only because
  the trigger took a tied day's reading arbitrarily.
- **The next readings**: the lowest and highest on the earliest day after
  `p_day`, each with day, source and line.
- **The ceiling** for `p_day` and for that next day, each read from
  `odometer_max_daily_km` at the instant that day's reading takes effect
  (D3).
- **The plausible maximum** (FR-INS-033, DR-020): the climb base plus the
  ceiling times the days since it, at least one day, as the trigger and
  `odometer_fit` count them today (`000021:43-44`, `000079:304`). Null
  when there is no base or no ceiling is configured (`000021:12-15`, the
  check stands down), and null past bigint, which no reading can exceed
  (review 0's B1).
- **The rate** (FR-INS-020): the average daily distance over the readings
  dated in the window that ends on `p_day` (D4), the same formula as
  `capture.go:234-235`, null when the window holds fewer than two days.

A same-day reading is not a climb base: two readings on one day cannot be
ordered, so the climb is judged from the latest earlier day, as today.

### D2. Every caller asks it

- **`app.odometer_fit`** keeps its signature and output columns, since
  `odometer_import_rows` and `check_odometer_reading` read them
  (`000079:401`, `:563`). Its body classifies against `odometer_bounds`
  instead of its own CTEs: `BELOW` under the floor, `ABOVE` over the next
  day's lowest, `CLIMB` over the plausible maximum, `NEXT_CLIMB` where the
  next day's highest climbs from this reading faster than that day's
  ceiling. Once written, this reading is the climb base for every reading
  on the next day, so the check covers that day's highest (U311 as
  amended after review 0's R1; measured to the lowest, the outcome
  depended on the order readings arrived). Its `prev_*` columns are the floor (they feed the manual form's
  confirm step, `000079:588-591`).
- **`app.check_odometer_plausible`**, DR-020's trigger, calls
  `odometer_fit` for `NEW`'s tenant, vehicle, day and km and raises `TY001`
  for `BELOW` and `ABOVE` and `TY002` for `CLIMB` and `NEXT_CLIMB`. The
  SQLSTATEs are unchanged, because `app.submit_inspection` traps exactly
  those two (`000076_capture_slice.up.sql:519`). The trigger then refuses
  exactly what the import and manual entry refuse, which `000079:258`
  already claims and which this makes true by construction.
- **`app.capture_odometer`** (D5) serves capture.

The trigger stays a separate trigger after `odometer_history_queued`; suite
95a pins that order and is unchanged.

### D3. The ceiling's instant

A day's ceiling is `config_for` at `least(end of that day, now())`. For a
reading dated today that is `now()`, so the trigger, the import, manual
entry and the capture read all use the ceiling in force now, and a row
effective later today does not reach this morning's reading (c14143's
definition of done). For a backdated reading it is the end of its day, which
c14143 says is right for that case.

"End of the day" is on UTC's calendar while `app.submit_inspection` dates
the reading on UTC's day (`000076:514`). TYRE-244 moves both to the tenant's
day; a `TODO TYRE-244` sits on the line.

### D4. The rate's window is tenant configuration

A new configuration key, `odometer_rate_window_days`, seeded at 90 for every
tenant at `-infinity`, so every tenant reads today's figure (rule 5). The
SRS names no window for FR-INS-020's projection. It is read at D3's instant.
The migration seeds existing tenants as 000078 seeded `forecast_band_slack`;
`seed_policy.py` ships it, and `provision_tenant.py`'s `DOMAINS` validates it
as `_positive`.

The window ends on the read's day and reaches back the configured number of
days (today `capture.go:238` counts back from UTC's today while ending on the
tenant's). One calendar, the read's day, for both ends.

### D5. `app.capture_odometer`: what capture serves

`app.capture_odometer(p_vehicle uuid, p_day date, p_keep_later boolean)`
returns, from `odometer_bounds` and nothing else:

- the last reading's km and day and its age in days to `p_day`
  (`lastOdometerKm`, `lastOdometerAt`, `lastOdometerAgeDays`): the floor;
- the climb base's km and age (`odometerBaseKm`, `odometerBaseAgeDays`),
  which the phone uses only to word its warning (D7);
- the plausible maximum (`odometerCeilingKm`, new on the wire);
- the projection (`odometerProjectedKm`, new on the wire): the last
  reading plus the rate times its age, rounded to whole km, null where
  `history.ts:73-74` returns null today (no reading, no rate, or an age of
  zero or less), and null past bigint (review 0's B1). It is capped at the
  plausible maximum, so the phone never warns about its own pre-fill when
  the window's rate outruns today's ceiling (review 0's R2). On a day before
  a later reading, as a resumed draft's, it is capped at the next day's
  lowest too, and null where it would leave a NEXT_CLIMB to the next day's
  highest, since the trigger refuses both (review 1's C1). It is null at
  or below the last reading, so a standing unit, a rate that rounds to no
  distance or a ceiling of zero or below never offers the last reading as
  itself (review 1's C2).

`p_keep_later` is today's treatment of a reading dated after the read's day
(`capture.go:219-222`): a read with no `startedAt` keeps such a reading as
its floor, since UTC dating writes one for a tenant west of UTC. True when
the read has no `startedAt`. It goes when TYRE-244 dates the write on the
tenant's day. `odometer_bounds` takes no such flag. With it set and a
reading dated after `p_day`, `capture_odometer` serves the highest reading
on the latest day of all as the last reading and floor, as
`capture.go:216-223` does today, with its day and its age to `p_day`, which
is negative, so the projection is null as it is today. The latest day, not
the earliest later one: a raw insert or a skewed submit can date a reading
more than one day ahead (red team round 1, M1).
The plausible maximum, the base and the rate stay `p_day`'s: the rate's
window ends on `p_day` (D4), so it no longer counts that later-dated
reading.

`capture.go` replaces its three LATERALs with one call, passing `d.day`.
It also serves `averageDailyKm`, from the function's rate, which the new
bundle no longer reads: a bundle loaded before the deploy reads it with a
strict `=== null` guard (`history.ts:74`), so a missing field would offer
"NaN" as its pre-fill and refuse it as below the last reading.

### D6. The cohort is a view

`app.v_cohort_wear_rate` (`security_invoker = true`) returns one row per
`(axle_class, axle_type)` with the mean of `app.wear_rate_mm_per_month` over
the tyres on open fitments, leaving out spares and LIFTING axles and tyres
with no rate. The rows are exactly what `capture.go:322-331` returns today.
`capture.go` selects the key and rate from it. FR-INS-035, BR-ANL-006,
BR-ANL-009 and BR-RPT-007 are cited once, in the view's header.

### D7. The phone compares with served numbers

`web/src/capture/history.ts`:

- `projectedOdometerKm` returns `odometerProjectedKm`.
- `odometerWarnings` warns when the typed km is above `odometerCeilingKm`.
  For whole numbers that is the same test as today's
  `(typed - base) / days > ceiling` against the same base, so the phone and
  the trigger now agree by construction. The message keeps its words; its
  "about N km a day" figure is worked out for display from the served base
  and age, and decides nothing.
- `odometerRejection` is unchanged: it already refuses below
  `lastOdometerKm`, which is the floor.

`captureContext.ts` takes the two new fields as optional, as it does
`odometerBaseKm` (`captureContext.ts:105-111`), and the new code tests them
with loose equality, so the new bundle against the old API degrades to no
pre-fill and no FR-INS-033 warning rather than a wrong one. The old bundle
against the new API keeps working on `averageDailyKm` (D5).

## Checks

The definition of done, made concrete:

1. **`odometer_bounds` and `capture_odometer`**, a suite section against the
   fixture:
   - a unit with no readings: every column null;
   - one reading: floor set, no base before its day, no rate, no projection;
   - several readings: base, plausible maximum, rate and projection equal
     hand-worked values;
   - two readings on one day (100,000 and 200,000): the floor for the next
     day is 200,000 and the climb base is 200,000 (c14138, c14150, U311);
   - the round 2 case: 100,000 then 100,900 on day D, and 101,800 on D+1
     at a 1,600 ceiling, is accepted (U311);
   - a ceiling row effective later today does not change today's maximum
     (c14143);
   - a window shortened by a configuration row changes the rate;
   - a reading dated the day after `p_day`: with `p_keep_later` it is the
     served floor and the projection is null; without it, it is not.
2. **The trigger**, in the same section:
   - with 100,000 and 200,000 on day D, 150,000 on D+1 is refused `TY001`
     (c14150's probe, which passes today);
   - a reading below one already on its own day is refused `TY001` (U310);
   - a reading leaving the next day's reading an implausible climb is
     refused `TY002`;
   - an `INSPECTION` reading refused this way still leaves the inspection
     written with its `DR-020` warning (FR-INS-020, errata E2);
   - a late outbox submit, its `submitted_at` dated before a reading
     already on the timeline, whose reading leaves that later reading an
     implausible climb: the inspection is written and its odometer is kept
     as a `DR-020` warning, not on the timeline.
3. **`odometer_fit` and the trigger agree**: for each case above, the row
   `odometer_fit` classifies as a clash is the row the trigger refuses, and
   a row it passes, the trigger accepts.
4. **The cohort**: the view's rows equal the old query's on the fixture, and
   a spare and a LIFTING-axle tyre with rates are left out.
5. **Go**: a test that the capture read's odometer fields equal
   `app.capture_odometer`'s for the same unit and day, and that
   `cohortWearRateMmPerMonth` equals the view's rows, replacing the not-nil
   check.
6. **Web**: `history.test.ts` covers the comparison with the served ceiling
   and projection; the arithmetic tests for the rate and the base go.
7. Every existing suite section on the odometer, the import (TYRE-322) and
   manual entry passes unchanged, except the cases that pin the
   lowest-of-day climb base (P47c, 94d's climb), which move with U311, and
   section 29's same-transaction ceiling case, which moves to a privileged
   case (D3); and the Appendix J agreement is
   untouched: nothing here reads or writes `app.v_exception`.
8. `make check` exits 0.

## Non-goals

- **Dating the odometer write on the tenant's day** (TYRE-244 c14125). It
  needs `app.submit_inspection`, about 800 lines
  (`000076_capture_slice.up.sql:27`), restated, and it is a tenant-day
  change like the rest of TYRE-244's register batch (row 33). TYRE-244 keeps
  it.
- TYRE-504 (a correction record for an accepted wrong reading) and TYRE-506
  (a raw insert naming a past inspection) stay separate.
- No change to `app.wear_rate_mm_per_month` or what FR-INS-035 warns on.
- No change to existing readings: they are records of fact (DR-018).
- No admin screen for the new key; it is set as the other configuration
  keys are.

## Release

One migration pair. Staging migrates itself on merge. A reading the stricter
trigger would refuse is only refused when written; the rows already on the
timeline are not re-checked. Nothing is owed by the owner after the merge.

No SRS row is owed. U310 reads FR-INS-032 ("the unit's last recorded
odometer") and BR-INS-002 ("may not decrease, across all sources") as they
stand: a reading already recorded on the same day is recorded. The new key
implements FR-INS-020's projection under rule 5, and §5.1's `configuration`
entity is a key and value, so it names no keys. U310 is recorded as a
comment on TYRE-509.

## Lead's calls

- **Scope: TYRE-244 c14138 to c14151 come here, c14125 does not.** The
  ticket leaves it to the spec ("if the spec confirms it"). c14125 restates
  `submit_inspection` (`000076_capture_slice.up.sql:27`, the write at
  `:512-516`) and is a tenant-day change, which is TYRE-244's own subject.
- **The trigger classifies through `odometer_fit`**, adding `NEXT_CLIMB`
  to it, and all three take a tied earlier day's highest reading as the
  climb base (U311), so the import and manual entry accept a correct
  reading after a same-day pair that their lowest-of-day base refuses
  today. `NEXT_CLIMB` makes the trigger stricter for a raw insert and for
  an inspection's reading dated before a later one: the import and manual
  entry already refuse that case (`000079:305`). An
  inspection's reading is dated by its `submitted_at` (`000076:514`), so a
  late outbox submit can land before a manual or imported reading; its
  refused value is kept on the warning record and never blocks the
  inspection (FR-INS-020, errata E2), which is the one rule applied to
  every writer. Source: c14143's design, and `000079:258`, which already
  promises that the trigger accepts what `odometer_fit` passes.
- **Two functions, one rule.** `odometer_bounds` is the rule;
  `capture_odometer` is capture's projection of it, as
  `app.target_pressure_for` is the one resolution that capture and the
  dashboard read (`capture.go:253-258`).
- **The window is configuration, default 90** (rule 5; precedent
  `forecast_horizon_days` and `inflation_compliance_window_days`,
  `db/seeds/provision_tenant.py:349-350`).
- **The ceiling's instant is `least(end of day, now())`** (FR-CFG-051;
  c14143 bug 4; the same form as TYRE-244 c13896's valuation bound).
- **The cohort is a `security_invoker` view** (db/CLAUDE.md, Adding a view;
  api/CLAUDE.md, Analytics reads relay views).
- **`averageDailyKm` stays on the wire, from the function's rate.** A
  bundle loaded before the deploy guards it with `=== null`
  (`history.ts:74`), so dropping it would offer "NaN" and refuse it
  (builder check). The app has no service worker (TYRE-154), so such a
  bundle lives only in a tab open across the deploy, but a driver mid-walk
  is exactly that tab.

## Left to the builder

- `LANGUAGE sql` or plpgsql for each function, and the pinned
  `search_path` that goes with it (db/CLAUDE.md, Adding a function); grants
  as 000079's (`:614-623`).
- The trigger's messages, as long as each names the unit, the readings and
  the days as `000021`'s do.
- How the down migration restores 000021's trigger body and 000079's
  `odometer_fit` body.
- Correcting the comments that described the old copies:
  `capture.go:97-101` and `:197-201` (the stale `mean_daily_km` reference),
  `history.ts:105-114`, `captureContext.ts:106-115`, and
  `docs/database-rules.md:227`.
