# Design: the capture slice. Damage, "Not the tyre I expected", the photo step and Today (TYRE-448, with TYRE-285, TYRE-152 and TYRE-319)

Ticket TYRE-448. It carries TYRE-285 (the driver's report that a tyre is
not the one on record), the screens of TYRE-152 (photographs; its server,
queue and office read merged as PR #266) and the Today screen named with
TYRE-319 (TYRE-448 comment 14258; `docs/implementation-order.md`, row 16).
The owner answered the product questions on 10 Dec 2026 (owner ruling U287,
TYRE-448 comment 14563); they are under "Settled by the owner".

**Requirements touched** (read in Confluence, SRS Parts 2 to 5 and the
Errata table on page 10878977):

- FR-INS-024 as revised by erratum E-57: a damage observation with a type
  from the tenant's list and an optional note. FR-EXC-028 is raised by it.
- FR-INS-027 and FR-EXC-029 as revised by E-59: the report that a tyre
  differs from the record, and the count of such reports.
- FR-INS-023, FR-INS-039, FR-INS-041 and FR-CFG-020 as revised by E-61:
  photographs, when one is asked for, and the tenant's setting.
- FR-INS-040 and DR-021: each warning shown and the driver's response.
- FR-OFF-005, FR-OFF-006: entries are written as typed and shown again on
  reopening. FR-OFF-008: the low-storage warning. FR-OFF-017, FR-OFF-018:
  compression and the separate photo queue (built in PR #266).
- NFR-USE-001 and NFR-USE-004: the three-minute median and gloves.
- IR-UI-014: no reading field is labelled inner or outer.
- Rules 1, 3, 5, 6 and 7 of CLAUDE.md.

**Two SRS rows are prepared**, both following from U287; see "SRS changes".

## Intent

Drivers are trained on the capture app as it stands after this slice. Three
things a driver sees at a tyre every week have no control today: damage, a
tyre that is not the one the app names, and a photograph. The server takes
all three already or nearly: the reading has a damage type and note that no
screen fills (`db/migrations/000001_init.up.sql:353-356`), photographs have
a queue, a route and an office read that nothing calls
(`web/CLAUDE.md`, "Nothing in capture calls `addPhoto` yet"), and the
"tyre differs" report has an erratum and no code
(`web/src/capture/PositionSheet.tsx:261-263`). The driver's home page is on
Tread's components but not Tread's Today layout.

The slice adds the three controls to the tyre sheet, the photo step where
the tenant requires one, the office's side of each, and the Today layout.
It must cost a clean tyre no tap (the capture target, CLAUDE.md).

## What exists today

- **Tyre sheet.** `PositionSheet.tsx` writes `damageFlag: false, note: null`
  on every save (`:121-137`). No Damage, Photo or tyre-flag control.
- **Draft.** `DraftPosition` has `damageFlag` and `note`, no damage type,
  no tyre flag (`web/src/capture/draft.ts:24-42`).
- **Payload.** `damage_flag` and `note` are sent, `damage_type` is not
  (`web/src/capture/payload.ts:14-26`). A position is sent once its tread
  readings are in (`:114-116`, `:148`).
- **Submit.** `app.submit_inspection` reads `damage_flag`, `damage_type`
  and `note` raw from each reading
  (`db/migrations/000060_per_trip_assignment.up.sql:1155-1168`), writes a
  server warning `FR-OFF-016` where the tyre sent is not the one fitted
  (`:1170-1185`), and stores each client warning from the reading's
  `warnings` array (`:1223-1228`).
- **Exceptions.** `app.v_exception`'s FR-EXC-028 row carries the note and
  not the type (`db/migrations/000045_exception_view.up.sql:331-339`).
  FR-EXC-029 is not a rule in the view or the catalogue
  (`db/seeds/tenant_library.py:89`); it is the dashboard tile "Unreconciled
  rig reports" (`web/src/dashboard/DashboardTiles.tsx:112-118`), counting
  pending FR-INS-063 warnings
  (`api/internal/httpapi/observations.go:58-67`,
  `api/internal/httpapi/dashboard.go:202-209`).
- **Reported differences.** A card on the Rigs screen
  (`web/src/fleet/rigs/ReportedDifferences.tsx:129`) lists rig reports
  with Apply and Dismiss; the record of a decision is
  `app.composition_observation`, one row per warning, append-only
  (`db/migrations/000044_*.up.sql:230-271`).
- **Photographs.** `web/src/capture/photoQueue.ts` holds, compresses and
  sends them; `addPhoto` (`:184`) has no caller. The four settings reach
  capture (`api/internal/httpapi/capture.go:387-403`). `PhotoCapture` and
  `DamageNote` exist in `web/src/ui/` and are barred from the capture
  entry (`web/eslint.config.js:297-309`). FR-INS-041's message tells every
  driver to take a photo whatever the setting
  (`web/src/capture/warnings.ts:99-110`).
- **Office.** The inspection page shows a Damage column, a Note column,
  photographs and each warning's label
  (`web/src/fleet/unit/InspectionPage.tsx:223-235`,
  `web/src/domain/vocabulary.ts:338-355`). The exception page shows
  photographs (`web/src/dashboard/ExceptionRecord.tsx:267`) and reads no
  `detail`.
- **Driver home.** `web/src/driver/DriverHome.tsx`: heading "My
  inspections", a "Carry on" row for a held draft (`:145-153`), the task
  groups, the install hint.
- **Configuration.** `damage_types` appears nowhere. A new key reaches an
  existing tenant as a first row at `-infinity` written by a migration
  (`db/migrations/000070_photo_record_and_settings.up.sql:24-37`).

## Settled by the owner

Before this run:

- Damage types are tenant configuration; the type is required by capture,
  the note optional; the server stores what it is sent and never refuses
  (U147 B4 and B5, TYRE-448 comment 13976; E-57).
- The tyre report is one toggle, "Not the tyre I expected", that names no
  tyre and never blocks; it is recorded as a server warning `FR-INS-027`
  and joins the Reported differences list and the FR-EXC-029 count; an
  inspection never opens or closes a fitment (U147 B6; U62; E-59).
- A photo step appears only where the tenant requires one; a Photo button
  is on every tyre; an owed photograph never holds Send; the review lists
  it and the office sees it as missing (U147 B1 to B3, C4; U272; E-61).
- No vehicle search on Today (U147 C6). No Wi-Fi setting before the pilot
  (E-62). The sheet is docked, not modal (U145).

On 10 Dec 2026 (U287):

1. **Today.** `/my` takes Tread's Today layout: date, a first-name
   greeting, the held inspection as an "Open on this phone" card with tyres
   read per unit, Continue as the footer button. The task groups stay as
   they are. No search, no settings icon. The "My inspections" heading and
   the carry-on row go.
2. **Leaving the list.** A tyre report clears by itself once a removal,
   fitment or rotation is recorded at that position after the inspection,
   and a controller can dismiss it with a reason.
3. **Photo step under "only on exception".** A tyre at or below the
   tenant's removal threshold, or uneven by the configured spread. A
   damaged tyre has the Photo button and owes nothing.
4. **Defaults.** (a) Every tenant starts with Cut, Bulge, Puncture, Uneven
   wear, Other. (b) Choosing a type records the damage; tapping the chosen
   type removes it and its note; the note box shows once a type is chosen;
   the Damage button then reads "Damage: Cut"; the review lists it. (c)
   The tyre toggle sits under the tyre's code at the top of the sheet; a
   second tap undoes it; the review lists it. (d) Under "mandatory" every
   tyre gets the photo step, with "Next tyre, photo later". (e) An owed
   photograph reads "Photo asked for, not received" on the inspection page
   and the exception page until one arrives. (f) The exception page shows
   the damage type and note.

## Goals

- A driver records damage in two taps, flags a wrong tyre in one, and adds
  a photograph from any tyre.
- Where the tenant requires photographs, a flagged tyre gets a photo step
  the driver can pass without a photograph.
- The office sees the damage type on the exception, the tyre report in
  Reported differences and the dashboard count, and an asked-for
  photograph that has not arrived.
- `/my` is Tread's Today.
- A clean tyre in a tenant that does not make photographs mandatory costs
  the same taps as today.

## Non-goals

- A screen that edits damage types. No route writes `app.configuration`;
  the list is set at provisioning.
- Naming the tyre found, or any fitment opened or closed by an inspection
  (E-59). The controller records the fitment events on the unit's page.
- An Apply action for a tyre report. There is nothing to apply.
- FR-EXC-029 as a rule in `app.v_exception`. It stays a count.
- A photograph required for damage (U287 item 3), the Wi-Fi setting and a
  Settings screen (TYRE-449), a vehicle search (U147 C6), Tread's "Due
  this week" section.
- `reading.wear_pattern`, which nothing fills and this slice leaves.
- Moving the inspection family onto the write list (ADR-0024, 8 Dec 2026
  entry: after the pilot).

## Anti-goals

- Nothing here blocks Send, asks for a confirmation or opens a modal
  (`web/CLAUDE.md`; U145).
- No damage type, threshold or photo rule is a constant in the web or Go
  code (rule 5). The default list lives in `db/seeds/seed_policy.py` and
  the migration.
- The server does not check a damage type against the list (E-57).
- "Pending" for a tyre report has one definition, in SQL. Go and the web
  do not restate it.
- No screenshot, fixture or e2e datum uses the BAC tenant; test data is
  Sandbox Fleet's.

## Constraints

- **Rule 1.** The one new table takes `app.enable_tenant_rls`, and the one
  new view `security_invoker = true` (`db/CLAUDE.md`).
- **Rule 3.** A reading, a warning and a dismissal are written once. A
  dismissal is a new row; nothing edits a warning. A warning cannot be
  added after its inspection commits (TY020, 000066), so everything about
  the capture is recorded by the submit.
- **Rule 7.** Damage, the tyre flag and held photographs live in the
  draft and the photo table until the server acknowledges them. Nothing
  new is read offline.
- **The entry bundle.** Capture's modules are in the entry's static
  closure, never behind a dynamic import, and the closure has ceilings
  (`web/CLAUDE.md:246-270`).
- **The three-tier pin.** The photo step is judged from capture's own
  warnings (`web/src/capture/warnings.ts`), as every capture warning is.
  Appendix J's 19, 11 and 9 do not move (`db/tests/004_tests.sql` §59,
  §8).
- `app.submit_inspection` is about 500 lines and a new version restates
  all of it (`000060:815`; the grep for a later definition found none).

## Approaches

**Where the tyre report's decision is recorded.**

1. *A table of its own, with an invoker function, as 000044 built the rig
   report's.* Chosen. The rig table cannot take it: its `combination_id`
   is NOT NULL and its actions are Applied and Dismissed
   (`000044:230-256`).
2. *Widen `app.composition_observation`.* Rejected: a tyre report has no
   rig and no Apply, so two of its columns and one enum value would mean
   nothing for half its rows.
3. *No record; a report clears only by a fitment change.* Rejected by the
   owner (U287 item 2): a mis-tap would stay until a tyre is changed.

**How an asked-for photograph is recorded.**

1. *As a client warning `FR-INS-039` in the reading's existing `warnings`
   array.* Chosen. It is what FR-INS-040 records: a prompt the phone
   showed and what the driver did. The submit stores it today with no
   change (`000060:1223-1228`). "Not received" is then derived: the
   warning exists and the reading has no photograph.
2. *A `photo_owed` flag judged at queue time.* Rejected: a photograph held
   at queue time can still fail to arrive, and the flag would say nothing
   was owed.
3. *The server judges it from the thresholds.* Rejected: the server never
   saw the setting or the warnings the phone showed, and the spread is
   judged only on the phone.

**Where the damage type's words live.**

1. *One key, `damage_types`, a list of the words the driver sees, stored
   on the reading as sent.* Chosen (Lead's call 1).
2. *Codes plus a labels key, as removal reasons have.* Rejected: removal
   reasons need codes because SQL tests them and the platform writes two
   itself (`db/seeds/seed_policy.py:62-92`). Nothing branches on a damage
   type.

## The design

### D1. Database: migration 000076

One pair, `000076_capture_slice`. Next suite section: 92.

**Damage types.** A new configuration key `damage_types`: a non-empty
list of distinct text values, the words shown to the driver. The default
is `["Cut", "Bulge", "Puncture", "Uneven wear", "Other"]`.

- `db/seeds/seed_policy.py` gains it in `CONFIG_DEFAULTS`;
  `db/seeds/provision_tenant.py` validates it in `DOMAINS` with the shape
  `_reasons` checks (`:248-260`). No value carries an apostrophe
  (`seed_policy.py:78-79`).
- The migration writes each existing tenant a first row at `-infinity`,
  skipping a tenant that holds the key, as `000070:24-37` does.
- `db/seeds/test_provision_tenant.py:500` compares against
  `CONFIG_DEFAULTS` and follows by itself. Suite sections 40f and 86f each
  pin other keys (`db/tests/004_tests.sql:4481-4495`, `:19639-19643`), so
  section 92 carries this key's own check: each fixture tenant holds the
  list above, which is both what `seed_policy.py` seeds and what the
  migration writes.

**The submit.** A new version of `app.submit_inspection(p_payload jsonb)`
with one addition. Where a reading carries `"tyre_differs": true` and a
`tyre_id`, it inserts one `app.inspection_warning` for that reading: code
`FR-INS-027`, source `SERVER`, `entered_value` the tyre id sent, no
response. It refuses nothing new. A reading with the flag and no tyre id
gets no warning. `damage_type`, `damage_flag` and `note` are read as they
are today. An `FR-INS-039` entry in a reading's `warnings` array is stored
as any client warning is.

The reading keeps the tyre id the driver was shown, as an FR-OFF-016
reading does (`000060:1170-1185`). See "What a flagged reading means".

**The exception detail.** `app.v_exception` is replaced with the same
columns; the FR-EXC-028 row's `detail` becomes
`{"damage_type": ..., "note": ...}`. `app.v_latest_reading` does not
carry the type (`000045:189-196`, `000011:258-290`), so that one branch
reads it from `app.reading` by `l.reading_id` (Lead's call 19).
`security_invoker = true` is restated. `app.evaluate_exceptions()` refreshes a record's detail on its
next pass, so open records gain the type without a backfill.

**The tyre report.**

- `app.tyre_difference_dismissal`: `id`, `tenant_id`, `warning_id`,
  `note` (NOT NULL, not blank), `created_at`, `created_by` (NOT NULL,
  default `app.current_actor_id()`), unique on `(tenant_id, warning_id)`,
  a composite foreign key to `app.inspection_warning (tenant_id, id)`
  with ON DELETE CASCADE and one to `app.app_user`. It takes
  `app.enable_tenant_rls`, `SELECT, INSERT` for `app_rw`, `UPDATE` and
  `DELETE` revoked, and an audit trigger, each as
  `app.composition_observation` has (`000044:230-279`).
- `app.v_tyre_difference`, `security_invoker = true`: the pending reports,
  one row per unit, position code and tyre shown. A report is an
  `FR-INS-027` warning with source `SERVER` on an inspection that is not
  voided. Reports of one unit, position code and tyre are one matter: the
  row is the latest of them, by the inspection's `received_at` and then
  the warning's id (Lead's call 23), with the count of standing reports received since the later of the last
  dismissal and the start of the open fitment (Lead's calls 20 and 25). The row is pending while both hold:
  1. neither it nor a later report of the same unit, position code and
     tyre has a dismissal, so a dismissal settles every report up to
     the one dismissed and a report made after it counts afresh. A
     dismissal still settles them if its own report's inspection is later
     voided (Lead's call 25);
  2. the fitment that held the tyre at that unit and position code when
     the row's inspection was received is still open: a fitment row for
     that tyre and unit, at a position with that code, with `removed_at IS
     NULL` and `created_at` no later than the inspection's `received_at`
     (`000001:285-305`, `:327`). The position is matched by code, as
     `app.tyre_holds_position` matches it (`000068:118-126`), because a
     unit's configuration can be revised under an open fitment.

  Clause 2 is U287 item 2. A removal or a rotation closes that fitment. A
  new fitment at the position needs it closed first
  (`one_open_fitment_per_position`, `000001:305`). A refit of the same
  tyre is a new row created later, so it does not bring the report back.
  A report whose reading already disagreed with the register at submit
  (the FR-OFF-016 case) is never pending.

  The view gives each reader what it shows: the warning, inspection and
  reading ids, the unit, the position, the tyre shown, the driver, the
  inspection's start and submit instants, and the count of reports.
- `app.dismiss_tyre_difference(p_warning uuid, p_note text)`: invoker
  rights, plpgsql, `search_path` pinned, EXECUTE revoked from PUBLIC and
  granted to `app_rw` (`db/CLAUDE.md`, "Adding a function"). It refuses a
  blank note and a warning that is not a row of `app.v_tyre_difference`
  (not found, not a tyre report, voided, dismissed or cleared already, or
  no longer the latest report of its position), with
  `TY012` for not found and `TY022` for the rest, each message distinct
  (`000044:482-520`). It inserts the dismissal and touches nothing else.

**Tests, `db/tests/004_tests.sql` section 92**, as `app_login`:

- a submit with `tyre_differs` true writes exactly one `SERVER`
  `FR-INS-027` warning on that reading; false or absent writes none; the
  flag without a tyre id writes none; the submit is accepted in each case;
- a client `warnings` entry with code `FR-INS-027` is not in the view;
- a report is pending after the submit; it leaves the view after
  `app.remove_tyre` at that position, after a rotation that moves the
  tyre, and after its inspection is voided; a change at another position
  leaves it; a later refit of the same tyre at the position does not
  bring it back; a report born in the FR-OFF-016 case is never listed;
- two reports of one unit, position and tyre are one row with a count of
  two; dismissing it settles both; a third report made afterwards is a
  new row with a count of one; a report at a position whose id changed
  with a revised configuration and whose code did not is still listed;
- a dismissal needs a note, is written once, refuses a rig report's
  warning, a cleared report and a report that is not its position's
  latest, records the bound actor, and leaves every fitment as it was;
- the other fixture tenant sees no report and no dismissal, and cannot
  dismiss one (the isolation sweep enrols the table by itself);
- `damage_type` is stored as sent when it is not on the tenant's list;
- the FR-EXC-028 row's detail carries the type and the note, a record's
  detail follows after a pass, and sections 59, 8 and 84 pass unchanged;
- every fixture tenant holds `damage_types` with the default list.

Check 4's allow-list is untouched (the new table is not edited in place).
`make db-provision-test` takes 000076 into its up, down, up range.
`db/CLAUDE.md` gains the table under "Append-only" and the range.

### D2. API

- **Capture configuration.** The capture context
  (`GET /api/capture/vehicles/{vehicleID}`) gains `damageTypes` in its
  `config`: the list in force now, or `[]` where the tenant has no row
  (`capture.go:387-403`).
- **`GET /api/tyre-differences`.** `ViewFleet`. Reads
  `app.v_tyre_difference`, narrowed to units the actor can see by the
  reading's unit, as `listObservations` narrows by the motive unit
  (`observations.go:116-121`). Newest capture first. Each row: the warning
  id, the inspection id and its start and submit instants, the driver, the
  unit's id and fleet number, the position's id and code, the tyre's
  id and code, and the count of reports.
- **`POST /api/tyre-differences/{id}/dismiss`** with `{"note": ...}`.
  `ManageAssets`, since the other way to close a report is a fitment
  change, which that capability gates (`units.go:785`, `:921`). The
  handler checks the report's unit is one the actor can reach, then calls
  the SQL function. Refusals map as the rig routes' do.
- **Dashboard.** The FR-EXC-029 figure is the pending rig reports plus the
  rows of `app.v_tyre_difference`, each from its one definition, each depot-narrowed
  (`dashboard.go:202-209`).
- **Inspection and exception reads.** Each reading on the inspection read
  gains `photoAsked`: true where the reading has an `FR-INS-039` warning.
  The inspection page shows "not received" where it is true and the
  reading lists no photograph. The exception read gains `photoOwed`: the
  position codes, of the record's one or two (`exceptions.go:374-387`),
  whose reading in the inspection the record was last seen on has an
  `FR-INS-039` warning and no photograph of its own. Only that inspection
  is judged: the one that raised the record is history, and a photograph
  is held to its own reading (Lead's call 21).

Go holds transport, the capability and the depot narrowing. It restates
none of D1's rules.

### D3. Capture: the tyre sheet

`DraftPosition` gains `damageType: string | null` and `tyreDiffers:
boolean`. `damageFlag` is true exactly when a type is chosen, and a note
is kept only with a type. Every change is saved as it is made and shown
again on reopening (FR-OFF-005, FR-OFF-006). The payload sends
`damage_flag`, `damage_type`, `note` and `tyre_differs`.

**Layout.** At the top, under the line that names the tyre, a toggle "Not
the tyre I expected", shown only where the register names a tyre at the
position. Below the readings, a row of two quiet buttons, Photo then
Damage, as Tread's tyre sheet draws them. All three are glove-sized
(NFR-USE-004) and none takes focus from the keypad's current field.

**Damage.** The Damage button opens Tread's `DamageNote` in the sheet:
the tenant's types as chips, and "Note (optional)" once a type is chosen.
Tapping the chosen chip removes the damage and its note. With a type
chosen the button reads "Damage: Cut". Where the tenant's list is empty
the button is not shown. The component gains the deselect; its words stay
Tread's.

**The tyre toggle.** One tap sets it, a second clears it. It changes
nothing else on the sheet: the driver reads the tyre in front of them.

**Closing.** A clean tyre still closes itself after the pressure hold
(`PositionSheet.tsx:227-233`). It does not close itself while the damage
panel is open, or where a photo step is due (D4); "Done" closes it.

**Taps.** Clean tyre: none added. Damage: two (Damage, a type), plus
"Done" since the sheet no longer closes itself. Tyre flag: one.

### D4. Capture: photographs

**The Photo button**, on every tyre under every setting (FR-INS-023).
One tap opens the phone's camera through Tread's `PhotoCapture` input
(`accept="image/*"`, `capture="environment"`). The photograph goes to
`addPhoto` and shows in the sheet as a thumbnail marked "On phone", with
Remove. The button is not offered past the tenant's per-position limit.
`photoQueue.ts` gains what the sheet needs: a position's held
photographs, and removing a held one.

**When a photograph is asked for.** One function in capture, from the
tenant's setting and the position's standing warnings:

| Setting | Asked for |
|---|---|
| `optional` | never |
| `on_exception` | the position has `FR-INS-036` or `FR-INS-041` standing |
| `mandatory` | every position |

**The photo step.** Where one is asked for and the position is complete,
the go key reads "Next: photo" and the sheet shows the step in place of
the keypad: the readings (tap one to go back to it), the warnings,
`PhotoCapture` with "Photo needed" and the reason "This fleet asks for a
photo of this tyre.", the damage note, and one button: "Next tyre" with a
photograph held, "Next tyre, photo later" without. "Next: photo" records
the warnings' responses as "Seen it" does today
(`PositionSheet.tsx:200-213`). Under `mandatory` a clean tyre goes to the
step after the pressure hold in place of closing.

**The record.** A position a photograph is asked for carries, in its
recorded warnings, one entry with code `FR-INS-039`, whether or not a
photograph was taken, with the response the other warnings get. It is
recomputed with them, so a corrected reading that no longer asks drops
it, and a position sent with its treads read and no pressure, which never
reached the step, still carries it where its warnings ask.

**Low storage** (FR-OFF-008). Where `photoRoom` answers "short", or
`addPhoto` answers `no_room`, `PhotoCapture` shows Tread's notice: "Not
enough space for photos" and "Keep reading. The office will ask for this
photo later." Readings are never held up.

**Other refusals from `addPhoto`**, shown under the button, never as a
dialog:

| Reason | Words |
|---|---|
| `limit` | "This tyre has all the photos it can take." |
| `undecodable` | "The phone could not read that photo. Take it again." |
| `too_large` | "That photo is too large to send. Take it again." |
| `encode_failed`, `write_failed`, `no_draft` | "Could not keep that photo. Take it again." |

**FR-INS-041's message** becomes "`N`mm difference across this tyre." in
every tenant. The step, where the tenant requires one, does the asking
(E-61).

**The outbox indicator's photo lines** stay as PR #266 shipped them.

**Taps where a photograph is asked for.** "Next: photo" stands where
"Seen it" stood. Then "Take photo", the camera, and "Next tyre": two taps
and the camera. Passing: one tap.

### D5. Capture: the review

"What the app found" gains a row per position, in position order, each
opening that tyre:

- damage: "Position 5: damage, Cut."
- the toggle: "Position 5: not the tyre expected."
- a photograph asked for and none held: "Position 5: photo asked for,
  none taken."
- a tyre with a damage note, the toggle or a photograph whose tread
  readings are not in, so it is not sent (`payload.ts:114-116`):
  "Position 5: no tread readings, so its damage note and photo will not
  be sent." It names only what the position holds.

Positions are named as the review names them today. Send is never held.

### D6. The office

- **Reported differences** (`ReportedDifferences.tsx`). Tyre reports are
  listed under the rig reports, newest first. One row per unit, position and tyre. Each row: the unit, the
  position in the place words the unit page uses, the tyre shown, the
  driver and when, "Reported 3 times" where the count is above one, "Open unit" and "Open inspection" links, and Dismiss
  with a required free-text reason, built as the rig report's dismiss is,
  with the hint "For example: tapped by mistake, or checked and the
  record is right." No Apply.
  A row says what to do: "Record the tyre change on the unit's page, or
  dismiss this report."
- **Dashboard tile.** Its label becomes "Reported differences", since the
  figure now counts both kinds.
- **Inspection page.** A reading with `photoAsked` and no photograph
  reads "Photo asked for, not received" in the Photos column. The warning
  labels gain `FR-INS-027`: "Not the tyre the driver expected" and
  `FR-INS-039`: "Photo asked for".
- **Exception page.** An FR-EXC-028 record shows the damage type and the
  note from `detail`, in place of "unmeasured". Any record shows "Photo
  asked for, not received" beside its photographs where `photoOwed` names
  a position, with the position's code on a record that spans two.

Words go through `web/src/domain/vocabulary.ts`.

### D7. Today (`/my`)

- **Head.** An eyebrow with the date in the tenant's timezone ("Thursday
  10 December"). The page's one `h1` is the greeting: "Morning, Sipho"
  before 12:00, "Afternoon, Sipho" before 18:00, "Evening, Sipho" after,
  by the tenant's timezone. The name is the first word of the display
  name (`web/src/auth/me.ts:9`); with none, the greeting stands alone.
- **Open on this phone.** Shown where the phone holds a draft the
  signed-in driver may carry on, by today's rule
  (`DriverHome.tsx:55`). One row per unit of the rig: the fleet number and
  "12 of 22 tyres read". The draft gains a per-unit summary (unit, fleet
  number, position count) written when capture has the vehicle's context.
  A draft without one shows the addressed unit and "12 tyres read".
- **Continue.** With that card, a primary button at the foot of the
  page: "Continue H14", or "Continue H14 + 2" for a rig with two more
  units. It opens the draft where the carry-on row did.
- **Below.** The task groups, their empty lines, the load and failure
  notices and the install hint, unchanged.
- The "My inspections" heading and the carry-on row are removed. There is
  no search and no settings icon; sign-out stays where it is.

### D8. The bundle and the camera

- `PhotoCapture` and `DamageNote` leave eslint's manager-only list
  (`web/eslint.config.js:297-309`); `PhotoGallery` stays on it. The entry
  grows by those two and the new capture code. Where a figure passes its
  ceiling, the ceiling is raised by a hand edit of
  `web/bundle-budget.json` with its reason, and the PR names the imports
  (`web/CLAUDE.md:263-270`).
- `Permissions-Policy` keeps `camera=()`
  (`web/staticwebapp.config.json:26`). See Lead's call 11 and the device
  check under "How we will know".

### What a flagged reading means

The toggle changes no reading. The reading is stored against the tyre the
app named, as it is when the register moved between capture and submit
(FR-OFF-016). So the tyre on record takes that reading into its history,
and the exception rules judge the position, until the controller corrects
the register. This is E-59 as written: the report is a warning beside the
reading, and a person reconciles.

The other way, storing such a reading with no tyre, is not built: every
rule in `app.v_exception` needs a tyre
(`000045:271`, `:283`, `:294`, `:307`, `:318`, `:329`, `:339`), so a worn
or damaged tyre the driver flagged would raise nothing. It would also
change E-59 and E-57. This section is the design as E-59 reads; the
approval message asks the owner to confirm it, and D1 changes if the
owner rules the other way.

## SRS changes

Two rows for the Errata table, prepared in
`docs/HANDOFF_srs_errata_TYRE-448_2026-12-10.md` for the owner's Cowork
agent. Both record U287.

1. **FR-INS-027; FR-EXC-029** (TYRE-285): how a report leaves the list
   and the count. The tyre shown is no longer recorded at the position, or
   a controller dismisses the report with a reason. A dismissal changes
   no fitment.
2. **FR-INS-039** (TYRE-152), cross-referring FR-CFG-020: for the POC the configured
   threshold FR-INS-039 names is the tread removal threshold. Under
   "mandatory only on exception" the photo step follows that warning or
   FR-INS-041's. Under "mandatory" every tyre gets the step. A damage
   observation or a pressure warning asks for none.

## How we will know it worked

- `make check` is green, with suite section 92, and sections 8, 59 and 84
  unchanged.
- Capture's unit tests and e2e cover: damage set, changed and removed;
  the toggle; a photograph from the Photo button; the step under
  `on_exception` and `mandatory`, with and without a photograph; the
  review's rows; a submit that carries all of it. Photographs in tests
  come from a fixture image through the file input.
- Office tests cover the tyre report's row and dismissal, the tile, "not
  received" on both pages, and the exception's damage type.
- Today's tests cover the greeting, the card with and without the per-unit
  summary, Continue, and no card for another driver's draft.
- `web-design-guidelines` has run over the changed UI files.
- `npm run bundle:check` passes, with any raised ceiling explained.
- **After the merge, on staging, the owner or a tester** takes a
  photograph from the Photo button on an iPhone (Safari) and an Android
  phone (Chrome), and sees it on the inspection page. If either phone
  does not open the camera, the header's `camera=()` is the first suspect
  and TYRE-152 takes the fix.
- The two SRS rows are pasted.
- TYRE-448, TYRE-285 and TYRE-152 each get a `Closes` line (TYRE-448
  comment 14258).

## Lead's calls

Engineering questions settled here, each with its source.

1. **`damage_types` is one key holding the words shown, stored as sent.**
   E-57 asks for the shape of `removal_reasons`, a list of distinct text
   (`provision_tenant.py:248-260`). That key has a second key of labels
   because `app.remove_tyre` tests the codes (`seed_policy.py:76-81`);
   nothing tests a damage type, and `reading.damage_type` is free text
   (`000001:354`). The inspection page already prints the stored value
   (`InspectionPage.tsx:223-235`). A renamed type leaves old readings
   saying what the driver chose.
2. **The tyre report is written by the submit from `tyre_differs`**, in
   the place and the way FR-OFF-016's warning is (`000060:1170-1185`).
   `entered_value` holds the tyre id, as that warning's does. A client
   entry with the same code stays a claim: the view asks for `SERVER`, as
   the rig report's reader does (`observations.go:58-67`).
3. **No warning where the reading has no tyre id.** The toggle is shown
   only where the register names a tyre, and the pending rule's fitment
   clause needs one.
4. **Pending is judged on the fitment, by `fitment.created_at` against
   `inspection.received_at`**, both the server's clock (`000001:299`,
   `:327`). Movements can be back-dated, so "recorded after the
   inspection" is read as "the fitment that stood at receipt has since
   closed". The exception pass reads `tyre_event.recorded_at` for the
   same question (`000068:637-640`), but a fitment closed outside the
   movement functions writes no event (`000068:573-575`), and the
   fitment's `created_at` is what keeps a refit from bringing a report
   back. The position is matched by code, as `app.tyre_holds_position`
   does (`000068:118-126`, suite section 84o).
5. **A table and an invoker function, not the write list.** ADR-0024's
   8 Dec 2026 entry moves named tables slice by slice and leaves the
   inspection family until after the pilot
   (`docs/adr/0024-trip-writes-run-as-a-definer-rls-binds.md:170-184`).
   The table's rules are constraints; a raw row that cites some other
   warning is inert, because the view joins on the code and the source. A
   finding that only a raw session reaches is graded Minor until then
   (U282).
6. **Dismiss is gated on `ManageAssets`** (`units.go:785`, `:921`). The
   same roles hold it and `ManageAssignments`
   (`api/internal/auth/auth.go:73-78`).
7. **FR-EXC-029 stays a count.** It has no row in the rule catalogue
   (`tenant_library.py:89`) and is a tile today
   (`DashboardTiles.tsx:112-118`). A rule in `app.v_exception` would move
   Appendix J's pinned numbers and give a tyre report the exception
   lifecycle, which E-59 does not ask for.
8. **The view is replaced, not dropped**, with the same columns, so
   `CREATE OR REPLACE VIEW` applies and nothing that reads it is rebuilt
   (`000045:239`; `db/CLAUDE.md`, "Schema changes are migrations").
9. **The asked-for photograph is a client warning `FR-INS-039`** stored
   by the existing loop (`000060:1223-1228`). ADR-0026 says the submit
   records it, because a warning cannot be added later
   (`docs/adr/0026-*.md:181-182`; 000066). "Received" is read from
   `app.photo`, which the upload writes.
10. **"At or below the removal threshold" is `FR-INS-036` standing**, and
    the spread is `FR-INS-041` (`warnings.ts:87-110`).
11. **The camera header is left alone.** The `camera` directive governs
    `getUserMedia()`:
    <https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Permissions-Policy/camera>.
    The `capture` attribute asks the browser for a file picker of the
    camera kind and names no permission or policy:
    <https://www.w3.org/TR/html-media-capture/>. Neither source says what
    a given phone does, so a device check on staging follows the merge.
12. **`PhotoCapture` and `DamageNote` join the entry.** Capture's code
    may not sit behind a dynamic import (`web/CLAUDE.md:257-259`), so the
    list is the only thing to change. `ChoiceChips` is not on it.
13. **The draft's new fields need no Dexie version.** The stores declare
    keys only (`draft.ts:88`, `:114`); a draft written before the change reads
    the new fields as absent, which the code treats as no damage, no
    flag and no summary.
14. **What a tyre with no tread readings holds is not sent.** Only
    captured positions are sent (`payload.ts:114-116`, `:148`), and queueing drops a photograph
    whose position has no reading (`photoQueue.ts:66`). D5 tells the
    driver before Send.
15. **Today's totals come from the draft**, since the rig's context is
    fetched live and may not be in hand on `/my`.
16. **No new SQLSTATE.** `TY012` and `TY022` are the rig report's
    (`000044:323`, `:332`) and already map to responses.
17. **The dashboard tile is renamed "Reported differences"**, the name of
    the list it counts (`ReportedDifferences.tsx:129`).
18. **Greeting hours are 12:00 and 18:00.** They are words on a page, not
    a tenant threshold.
19. **The damage type reaches the view through one join in the
    FR-EXC-028 branch**, not a new column on `app.v_latest_reading` or
    `app.v_reading_detail`, which other views read (`000045:186-188`).
20. **Reports of one unit, position and tyre are one row.** A driver who
    flags the same tyre on five daily inspections has said one thing; five
    rows, five on the tile and five dismissals would bury the list. The
    rig reports stay one per warning (`observations.go:58-67`), since each
    describes a rig as a whole. The dismissal table still holds one row
    per warning, the one dismissed. An inspection holds one reading per
    unit and position (`000001:358`), so it can give a tyre one report:
    the count is the number of inspections that flagged it, and "Reported
    3 times" means three inspections (confirmed with the owner at
    approval, U288).
23. **"Latest" and "later" among reports are judged by the inspection's
    `received_at`**, the server's clock (`000001:327`), not `started_at`,
    the phone's. A report from a phone whose clock runs behind would
    otherwise sort before a dismissed report and be settled unseen (red
    team round 1). A dismissal settles the reports received no later than
    the one dismissed.
24. **The dashboard's wire field keeps its name,
    `pendingCompositionReports`**, and counts both kinds. A renamed field
    reads as NaN in an office tab left open across the release
    (`web/src/format/numbers.ts:8-14`). The web treats a failed read of
    the tyre reports as none, with the rig reports still shown, as it
    tolerates an older API elsewhere (`web/src/auth/me.ts:6`,
    `web/src/capture/captureContext.ts:62-64`).
25. **A dismissal outlives a void, and the count starts at the open
    fitment.** A dismissed report whose inspection is later voided is
    never listed, but its dismissal still settles the earlier reports, or
    a void would bring back a matter a person closed. Reports made before
    the open fitment was created were settled by that fitment change, so
    the count leaves them out (red team round 1).
22. **A dismissal's reason is free text, required, with no list to pick
    from**, as the rig report's is (`000044:253-256`, `:482-486`). The
    form's hint gives the two expected cases: a mis-tap, or the record
    checked and found right. A fixed list would be tenant configuration
    (rule 5) and nothing reads the reason but a person.
21. **On the exception page only the inspection last seen on is judged
    for an owed photograph**, per position code. The page lists
    photographs from the raising and the latest inspection
    (`exceptions.go:374-387`); the latest is the record's current fact,
    and `app.photo` holds a photograph to one reading.

## What is left to the builder

- The SQL of the view, the function and the new submit version, the down
  migration (for the configuration rows, as 000070's down does), and the
  test names.
- Route file names and JSON field names beyond those given.
- The sheet's markup and CSS on Tread's tokens: how the damage panel and
  the photo step sit above the keypad, how the keypad gives way to the
  phone's keyboard for the note, thumbnail object URLs and their release.
- `DamageNote`'s deselect and `photoQueue.ts`'s two new exports.
- How the draft's per-unit summary is written.
- e2e fixtures, in Sandbox Fleet.

## Rejected

- **A photograph required for damage.** U287 item 3.
- **Validating the type on the server.** E-57.
- **A "tyre differs" exception rule.** Lead's call 7.
- **Nulling the tyre on a flagged reading.** "What a flagged reading
  means".
- **A Settings icon that opens nothing.** TYRE-449 is after the pilot.
