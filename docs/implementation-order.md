# Implementation order

Reordered **24 Dec 2026** for the office redesign (TYRE-517, U315), at
`develop` @ `a2db8789`: every open ticket without the `post-poc` label was
listed against the queue. The plan before it was the pilot audit's of 21 Oct
2026 (TYRE-452, U145 to U147). The agent-setup audit's tickets, TYRE-544 to
556, were placed on 25 Dec (TYRE-513, U361); TYRE-543 has its own pull
request and no row. **Development is paused until January 2027** (U296), and
**the launch date is open** (The pilot plan).

**Jira is the live authority.** This page exists so a session working in the
repo can see the shape of the queue without leaving the codebase. Where this
page and the board disagree, the board wins, and the disagreement is a bug in
this page. Re-verify before trusting anything below; the method is at the
end.

A row here is a sequencing claim, not a scope claim. Each ticket's own
definition of done, and its later scope comments, govern what gets built.
`docs/delivery-history.md` records what merged, batch by batch, to 1 Nov
2026; after that, `git log` and the board are the record. A citation
written as `docs/implementation-order.md §B5` (or §B6, §B7)
resolves to the same-named section there.

## Two ordering rules

Dependency first. Then, more sharply: an integrity rule is cheap before pilot
data exists and expensive after, because afterwards it has to be retrofitted
around rows that already violate it. That is why TYRE-432 made configuration
rows written once before BAC's are provisioned, why TYRE-168 fixed distance
coverage before TYRE-322 imported odometer history, and why the register
batch lands before the measured window.

Two standing rules from B5's close-out apply to every branch: the API
container is restarted immediately before every `make e2e` and never reused
across two runs, and no test derives a tenant-relative date from the browser
or CI clock (`docs/lessons.md`, 2026-09-03).

## The run queue

`make pipeline` runs one job at a time in this checkout (TYRE-486). Launch
the rows top to bottom. A row launches only after the row before it has
merged, because a new run stops while another run's PR is open (`/pipeline`,
Before anything). When a row's PR merges, close-out deletes the row (its
step 5). The rows left keep their numbers, so a reference to a row stays
right. The order is a default the owner can change; the last column, each
row's dependencies, is not.

How to read a row:

- **Launch** is the whole command. One key is a large ticket, unless the
  lead calls it a small fix. Several keys are a small-fix bundle, and the
  run stops if the lead calls any key not small; launch again without it.
- **Carries** names the tickets that ride in the same PR. Each pairing comes
  from the tickets' pilot audit comments of 21 Oct 2026 or a later ruling,
  and the tickets' comments say it too. The PR
  body carries a `Closes` line for each carried key. Close-out acts only on
  the keys a PR names, so check the carried keys after the PR merges. A
  "fold" is a ticket that is Done on the board whose work lands here.
- **Before it starts** names what is not code: an ADR, an answer or an asset
  from the owner or BAC, a live step, a row that must merge first.
- A key with more than one PR, as TYRE-243 has, launches again only once
  the owner has deleted its state directory under `.superpowers/sdd/` and
  its merged branch (`/pipeline`, Before anything, step 3).

The board's sprints ("Pilot build 3" to "Pilot build 7") still hold the
order from before 24 Dec. They are cut again once the owner has chosen the
launch date. Until then this page has the order.

If a lead rules a red-team Critical or Important into a ticket, refuse it:
U191 says it is fixed on the branch. Read `/usage` before each launch: the
weekly limit resets on Monday at 01:00 SAST.

**The pull requests of TYRE-513 come before the queue.** The owner ruled on
the agent-setup audit on 24 Dec (U336 to U377, comment 14763). What is left
is a few small pull requests, in this order: CI skips its slow jobs when only
documents change (U351), `make check-changed`, the comment standard (U353),
the new instructions with subagents in place of the agent team and the cloud
session's part (U339, U343, U348, TYRE-499), and the faults in the `Save`
sketch that slice 4 copies. Row 74 is the first run on the new instructions.

### Before BAC starts

Slice numbers are those of The office redesign, below.

| # | Launch | Carries | Lane | Before it starts |
|---|---|---|---|---|
| 74 | `/pipeline TYRE-529`, in a cloud session | slice 2, one small fix, as the test of a cloud run (U343) | web | the new instructions merged |
| 58 | `make pipeline T=TYRE-518` | slice 2, the first job | web | TYRE-517's pull request merged, so the run can read the design files |
| 59 | `make pipeline T="TYRE-519 TYRE-520 TYRE-522 TYRE-523 TYRE-524 TYRE-526 TYRE-527 TYRE-528"` | slice 2, eight small fixes | web, API | none |
| 75 | `make pipeline T="TYRE-545 TYRE-548"` | a form left open past midnight; the build on each inspection (U367) | web, capture | none |
| 32 | `make pipeline T=TYRE-479` | none | process | none |
| 60 | `make pipeline T=TYRE-531` | slice 3, one way to read | web | none. A large run |
| 76 | `make pipeline T=TYRE-556` | the 610 faults under comments sorted, each with a home ticket, and the check on it (U362) | process | none |
| 57 | `make pipeline T=TYRE-514` | slice 4, one way to save; folds 159 and the retry card part of 187; closes TYRE-501's #280 MB-1 to MB-4 and #295 MB-1 (U306) | web | row 60. A large run: its spec takes the owner's look at one form in `/dev/design` |
| 77 | `make pipeline T=TYRE-555` | the 81 down files deleted (U360) | database, process | none |
| 30 | `make pipeline T=TYRE-462` | none (U173). Rows 62, 64, 21 and 65 build their new routes with its key | database, API, web | row 57 |
| 78 | `make pipeline T=TYRE-544` | none | database, API | row 30 |
| 61 | `make pipeline T=TYRE-521` | slice 5, plain names and a shorter menu | web | two or three people have tried the prototypes (U372). A large run |
| 23 | `make pipeline T=TYRE-284` | slice 6, which trucks are late | database, API, web | none. Its spec names the read that hands out the on-time figures |
| 80 | `make pipeline T=TYRE-256` | none (U370) | database, API | none |
| 62 | `make pipeline T=TYRE-525` | slice 7, Today; 363 | database, API, web | **BAC's answer: will it use depot managers and technicians?** If it will, row 67 comes before the launch too. A large run |
| 29 | `make pipeline T=TYRE-464` | slice 11a (U178) | web, capture | a note on the Confluence prototype page is in its definition of done |
| 63 | `make pipeline T=TYRE-533` | slice 11b | web, capture | none |
| 64 | `make pipeline T=TYRE-358` | slice 8, tyre problems; the `app.exception` write-list part of row 22 (U281); TYRE-501's #287 M2 | database, API, web | none. A large run |
| 26 | `make pipeline T=TYRE-459` | its sites of the lock-mode change (U307, comment 14643) | database, API | none. It and TYRE-105 in row 33 both restate `app.set_vehicle_status`; the second one rebases |
| 21 | `make pipeline T=TYRE-133` | slice 9, inspections and asking for them | database, API, web | row 26, which it builds on. A large run |
| 43 | `make pipeline T=TYRE-496` | the `app.fitment` write-list slice and its two EXCLUDE constraints (U281); its sites of the lock-mode change and the lock order comment (U307, comment 14644); TYRE-515 (U309) | database, API | none. If the fix is the exclusion constraint, staging's and production's fitment rows are checked for overlaps before its migration reaches them, a release step on the PC |
| 79 | `make pipeline T=TYRE-553` | none (U369) | database, API, web | none |
| 65 | `make pipeline T=TYRE-530` | slice 10, the truck page; 140 and 115, fold 141; TYRE-493's #262-2 | database, API, web | row 43, which changes the same functions. A large run |
| 66 | `make pipeline T=TYRE-535` | slice 11c; TYRE-501's #304 CR1 | web, capture, database | none |
| 22 | `make pipeline T=TYRE-243` | slice 2 of the ticket, notifications | database, API, web | the owner's word on which service sends the email, which is parked (TYRE-513, comment 14763), so the queue passes this row until it is given; row 9's state directory (`.superpowers/sdd/2026-12-06-pipeline-TYRE-243/`) deleted |
| 24 | `make pipeline T=TYRE-320` | 502; fold 290 | database, API, web | the export ADR first; the owner's word on TYRE-502 |
| 27 | `make pipeline T=TYRE-465` | the audit's three capture slices: Review and Done, the photo notice, the keep above the sheet (U180, U308, comment 14641); the skipped photo (comment 14736) | web, capture | the owner's words for the sending state, asked at the spec |
| 28 | `make pipeline T=TYRE-466` | none (U188) | web, capture | a design choice that the spec settles |
| 31 | `make pipeline T=TYRE-468` | none (U189) | database | none |
| 44 | `make pipeline T=TYRE-490` | none (U238) | database tests | none |
| 48 | `make pipeline T=TYRE-467` | the `app.combination` write-list slice and its end-after-start CHECK (U281); its sites of the lock-mode change (U307, comment 14645) | database, API | none |
| 49 | `make pipeline T=TYRE-489` | the `app.tyre_receipt` and tyre price columns write-list slice (U281) | database | none |
| 81 | `make pipeline T=TYRE-546` | none (U363) | database, API, web | row 49, which writes the rule for the price columns. One valuation-verifier pass |
| 82 | `make pipeline T=TYRE-504` | none (U364) | database, API, web | none |
| 33 | `make pipeline T=TYRE-123` | 120, 121, 244, 131, 113 and 105: the register batch, one migration and one valuation-verifier pass; folds 221, 360 and 310's item 2 | database, API | none. It merges before the measured window |
| 34 | `make pipeline T=TYRE-245` | 112: the suite PR; folds 246, 294, 316 and 375, 62's suite half and one assertion of 248 | database tests | none |
| 45 | `make pipeline T=TYRE-495` | the `app.retread_job` and `app.casing_valuation` write-list slice, with one open job per tyre (U281) | database, API | none. One valuation-verifier pass |
| 83 | `make pipeline T=TYRE-377` | only the button that turns a person off (U365) | database, API, web | none |
| 86 | `make pipeline T=TYRE-551` | 552: both change the deploy workflow (U375, U376) | process | none |
| 84 | `make pipeline T=TYRE-547` | none (U366) | web | the owner's yes to its words |
| 85 | `make pipeline T=TYRE-549` | none (U371) | API, process | none |

Then TYRE-321, the readiness week.

### After BAC has started

First the parts of rows 57, 64 and 65 that could wait, if they were cut
off (The office redesign, Where to cut a large slice). Each is the same key
launched again.

| # | Launch | Carries | Lane | Before it starts |
|---|---|---|---|---|
| 67 | `make pipeline T=TYRE-532` | slice 12, depots; 76 (an ADR-0006 amendment rides in the PR); 268 | database, API, web | BAC's answers about its depots |
| 68 | `make pipeline T=TYRE-534` | slice 13, tyres | database, API, web | none |
| 69 | `make pipeline T=TYRE-536` | slice 14, deliveries and the retreader | database, API, web | none |
| 70 | `make pipeline T=TYRE-537` | slice 15, money and reports; 354 and 367; folds 362 and 355; 366 only if BAC runs two or more operating groups (B26) | database, API, web | row 24 |
| 38 | `make pipeline T=TYRE-377` | slice 16, people | database, API, web | row 83's state directory and branch deleted |
| 41 | `make pipeline T=TYRE-243` | slice 17, fleet rules: slice 3 of the ticket, and 58's check | database, API, web | row 22's state directory and branch deleted |
| 40 | `make pipeline T=TYRE-441` | 455: one spec (U162) | database, API, web, capture | the end of the four measured weeks, because it changes the driver's phone (U317). 455's SRS errata paste blocks its close. It adds a trailer's distance up from its horses' odometers (U369), and takes over from row 79 |
| 71 | `make pipeline T=TYRE-538` | slice 18, trailers changed on the truck; Rigs and Fitments retired | database, API, web | row 40 |
| 72 | `make pipeline T=TYRE-539` | slice 19, the driver's smaller faults | database, API, web, capture | the end of the four measured weeks, so that drivers have used the app for a month; row 28, which it builds on |
| 73 | `make pipeline T=TYRE-186` | slice 20, tidying up; 156 and 157. TYRE-443 closes with it | web, API | every row above |

TYRE-214, taking back the last change of a wheel, comes after the pilot. It
stays closed until then.

**Not a pipeline run.** Each waits on the owner or a live step:

- TYRE-381: merged in #165. It closes on the device check on deployed
  staging, on Android Chrome and iPhone Safari (comment 14137).
- TYRE-438: merged as #231; the deploy identity was narrowed on staging
  on 19 Nov and on production on 14 Dec (comment 14714). It closes on the
  owner's word.
- TYRE-498: its measurement of a run on the Opus lead is posted (TYRE-322,
  comment 14625), so it closes on the owner's word.
- TYRE-321: the readiness week: driver training, BAC onboarded on
  production and the 7-day live run.
- TYRE-398: narrowed to a signed-in release step in
  `docs/runbooks/environment-release.md` (B35), written with a release.
- TYRE-493: candidates B, C and A are audited (12 Dec, comments 14627 and
  14640), and their Replaces are placed in rows 57, 26, 43, 48 and 27 (U306
  to U309). It stays open for the candidates later runs add.
- TYRE-510: merged in #313. The reset of the demonstration tenant runs on
  staging on the owner's go, and the demo sign-ins are checked after it.
- TYRE-517: slice 1 of the office redesign, records only. Tread's artifact
  is changed. It closes when the SRS rows are pasted.
- TYRE-453: during the pilot, once BAC has keyed its sheets.

**Open with no place yet**, for the owner to place:

- TYRE-516 (Medium): a migration numbered at or below `develop`'s head never
  runs on staging or production, and CI does not say so. Until it is done,
  check the number just before each merge.
- TYRE-540, 541 and 542 (Low), from the Tread review: a wheel layout does not
  say what kind of vehicle it is for (FR-VEH-011); the database does not
  check the odometer of a tyre move; and a form that receives and fits all
  tyres of one truck, only if setting BAC up proves slow.
- TYRE-506 (Low): a raw insert naming a past inspection, from #295. After
  the pilot.
- TYRE-469 (U189), Low.
- TYRE-501 collects the Minors that runs leave open; row 47 cleared its
  predecessor once (#278, U283).

## The pilot plan

**Paused 14 Dec 2026 to January 2027 (U296).** The owner took on contract
work; a run may still happen now and then, but the plan assumes none.

**The launch date is the owner's to choose, and is open (U315).** The rows of
the queue from 74 down to 63 are the same for all three choices, so work can
start before it is chosen. Only BAC needs to hear a date sooner.

| Choice | Runs | BAC is set up and starts | The four measured weeks open |
|---|---|---|---|
| Every row under Before BAC starts | about 49 | week of 8 Mar 2027 | about 15 Mar |
| **The same, without the three parts that can wait. Recommended** | about 46 | week of 1 Mar | **about 8 Mar** |
| Rows 74 down to 63, then rows 43, 48, 49, 81, 33, 84, 85 and 86 | 25 to 28 | week of 8 Feb | about 15 Feb |

The dates assume that full-time work starts again on Mon 4 Jan 2027, at the
pace of pilot builds 1 and 2: 15 rows merged from 5 to 11 Dec (#261 to #295),
against a plan of 15 over two weeks. The rows left are larger. Every week
later moves the dates a week, and there is no slack in any of them. The 13
rows the audit added, 74 to 86, put about two weeks on each choice. Runs from
the cloud in the week of 28 Dec take some of that back (U343).

- **How to know in time.** If rows 74, 58, 59, 75, 32, 60, 76 and 57 have
  merged by the evening of 12 Jan, ten runs with their cuts, then 8 Mar
  holds. If they have not, rows 34 and 44 go out first, because they change
  only the database's own tests, and the date is set again from the pace seen.
- **What waits until BAC has started (U317),** each with a Must: TYRE-441
  with 455 (FR-FIT-025), 76 (FR-AUT-008), 366 (FR-DSH-011), the rest of 377
  (FR-AUT-010), the last part of 243 (FR-EXC-004, 005), and 354 with 367
  (FR-ANL-007).
- **What the four measured weeks refuse (U373).** No change to the phone
  merges in them, except a fix for a fault that loses, blocks or corrupts an
  inspection.
- **What the smallest set leaves out.** A worn tyre moved to another wheel
  still drops off every list. A controller asks for every inspection by hand.
  Nobody gets an email about an urgent tyre, and there are no reports. A
  wrong odometer reading stays, and turning a person off is not a button. Rows
  27, 28 and 66 change the driver's phone, so they wait until the four
  measured weeks are over.

A run during the pause can start from a cloud session on the
"TyrePlatform" environment, whose setup script gives each container
Postgres 16, `migrate`, Node 24 and the superpowers plugin (`docs/lessons.md`,
2026-11-29 and 2026-10-20). A cloud session has no Docker daemon, so
`make check` there runs the gates that need no Docker and the PR's CI is the
full gate (TYRE-497); CI runs on a pull request, not on a push to a session
branch. `make pipeline` cannot launch there: a cloud session starts a run as
`/pipeline`, once the new instructions have merged (TYRE-499, row 74). A row
with a live step needs the PC.

The database lane takes the next migration number and suite section in
turn: the next free pair is **000082 and section 97** (24 Dec), taken by
whichever database branch is cut first.

TYRE-321's restore rehearsal (NFR-BAK-004, U147 B34) ran on 3 Nov: staging
restored to a point in time in about 8 minutes, every table matching, and
`docs/runbooks/restore-a-database.md` was written from the run. NFR-BAK-005
and 006 exclude a region-wide outage (U166, TYRE-321 comment 14113).

TYRE-453, the backfill of BAC's paper sheets (FR-IMP-009), lands during the
pilot once BAC has keyed its sheets; it is not a pilot gate (U147 A11).

### After the pilot

TYRE-449, Tread's per-device settings (C8). TYRE-554, the major library
upgrades that Renovate proposed, once the four measured weeks are over; its
security check and its `renovate.json` rule come first (U355). Also 209 with
236, 227, 263, 311 and 361, and the `post-poc` tickets below.

## The office redesign

The Tread review of December 2026 scored the app as it runs, drew two sets
of new office pages, tried them, and wrote a plan of 20 slices. The owner
approved it on 24 Dec 2026. **The rulings U315 to U335 and the numbered
decisions are on TYRE-517** (comment 14726). Agents and language models
gave every score. No person has tried the pages yet, so a good score says
that a page is worth showing to people and not that they will cope.

**What a run reads.** The ticket, then the files it names in
`docs/superpowers/specs/2026-12-office-redesign/`:

- `07-prototypes.md`: every page, what the build changes on the drawings, and
  what the last round still found on each. Read both lists with the drawing.
- `08-tread-rules.md`: the changed rules of Tread, by code (TK1, OF2). Tread's
  artifact (ADR-0020) has them under "The rules for an office page", and
  draws the first five pages under "Office pages".
- `09-target-structure.md`: `Load` and `Save`, and the eight things a page
  still has to get right. `sketch/` and `sketch-report.md` are the proof.
- `words.ts`, every word for a tyre, a problem, a place and a day, and
  `panels.ts`, two repairs the kit's panels need.
- `queries/`: the SQL that showed each fault, on a copy of the test database.
  They are evidence. Never run one on staging or production.

The review's other files (the scorecard, the roles, the screenshots, the
plan) stay on the owner's PC until slice 20 is done, so a ticket repeats
what its run needs from them. A code such as F8, MA-14 or AR20 is one of
their rows.

| Slice | What it gives | Ticket | Row |
|---|---|---|---|
| 1 | The rules settled on paper | TYRE-517 | none |
| 2 | No single slip does harm, and a dangerous tyre keeps its mark | TYRE-529 alone; TYRE-518; then 519, 520, 522, 523, 524, 526, 527 and 528 as one bundle | 74, 58, 59 |
| 3 | One way to read | TYRE-531 | 60 |
| 4 | One way to save | TYRE-514 | 57 |
| 5 | Plain names and a shorter menu | TYRE-521 | 61 |
| 6 | Which trucks are late, by name | TYRE-284 | 23 |
| 7 | Today, the controller's first page | TYRE-525 | 62 |
| 8 | Tyre problems, worked from one page | TYRE-358 | 64 |
| 9 | Inspections, and asking for them | TYRE-133 | 21 |
| 10 | The truck page | TYRE-530 | 65 |
| 11 | The driver's serious faults | TYRE-464 (11a), 533 (11b), 535 (11c) | 29, 63, 66 |
| 12 | Depots | TYRE-532, with 76 | 67 |
| 13 | Tyres | TYRE-534 | 68 |
| 14 | Deliveries and the retreader | TYRE-536 | 69 |
| 15 | Money and reports | TYRE-537, with 354, 366 and 367 | 70 |
| 16 | People | TYRE-377 | 83, 38 |
| 17 | Fleet rules | TYRE-243, last part | 41 |
| 18 | Trailers changed on the truck, then Rigs and Fitments retired | TYRE-538 | 71 |
| 19 | The driver's smaller faults | TYRE-539 | 72 |
| 20 | Tidying up behind the redesign | TYRE-186, with 156 and 157 | 73 |

Where a ticket is older than the review (TYRE-514, 284, 358, 133, 464, 377,
243, 441 and 186), its comment of 24 Dec 2026 is the wider scope and wins
over the description.

### Rules every slice carries

CLAUDE.md's non-negotiable rules, and these:

- A tyre rule goes in SQL with a test. The app shows what the server judged.
- Labels that separate measured from estimated stay beside the figure.
- The driver's flow gets no extra tap and no extra second. The one question
  before sending (U329) is the exception, and only when tyres are unread.
- Hiding a button is a courtesy. The server still checks.
- A new route that changes a truck, its tyres, its problems or its requests
  answers 404 when the truck is outside the person's depots. A Go test
  proves it for a depot manager.
- Somebody with a depot sees each truck and each trailer by its own home
  depot, as today. A trailer of another depot behind their truck is shown by
  its number, with "belongs to another depot", and no reading of it leaves
  the server. A trailer of theirs behind another depot's truck has a row of
  its own, which names that truck (U149). The drawings show more than this;
  the build does not. Slice 12 says who decides whether it stays.
- A new route that writes takes the key from TYRE-462, with its test: the
  same key twice writes once.
- A function that writes a guarded table follows ADR-0024 and belongs to
  `app_writer`. Rows 64, 43, 45, 48 and 49 take the raw write off problems,
  fittings, retreads, rigs and deliveries, and a later slice changes the
  version they leave.
- Never "unsafe", "illegal", "unroadworthy", "fail" or "minimum".
- Office pages work from 1280 wide, in Daylight and in Night shift, with
  44 px targets.

### Where to cut a large slice

A job is as large as one review can hold. These seven are large. Each cut
leaves an app that works, so the planner can take it or leave it. The cuts
of slices 3, 4, 8, 9 and 10 are counted in the runs above, and those of 5
and 7 are not. Each later part launches the same key again.

| Slice | First | Then | Can wait until BAC has started |
|---|---|---|---|
| 3 | The module, the retry rule, the truck page and the problem list | The other reads, lint, and the pages that say no | |
| 4 | Step 1 of the ticket: the four rules, in today's form hook | `Save`, and the forms folder by folder | Forms out of the table rows |
| 5 | The words, and no code on any screen | The menu, and adding a truck or trailer | |
| 7 | The read, the controller's page and the late list | The organisation admin's version, what drivers reported, and the pages for reports and spares | |
| 8 | The rules in the database, with row 22's part | The trucks with their problems, the proof, and taking or giving everything on a truck in one save | Marking several problems as fixed in one save, each with its own pressure, and ticks across trucks |
| 9 | Asking, taking back, and what drivers sent in | Schedules and the daily job | |
| 10 | The one read and the drawing, with today's forms opened from it one at a time | The swap, fitting and the odometer question | Moving tyres on the drawing, and the new columns in the list. Today's form stays until then, and TYRE-140 stays open with it |

## The Tread rework (epic TYRE-443)

Every route moved to Tread in #151 to #154 (U156, 26 Oct 2026);
`docs/delivery-history.md` records the stack. The design spec is
`docs/superpowers/specs/2026-10-26-tread-frontend-design.md`, ADR-0020
holds the capture rulings and the navigation rule, and ADR-0022 the
frontend layers. The epic stays open for:

- The office redesign, above. It closes with slice 20.
- TYRE-449, after the pilot.
- The old Radix Select (`web/src/ui/legacy/`), which Dashboard's and
  Exceptions' filters keep until a Tread select keeps the combobox role.
  Until then not every route renders only Tread.
- A web-design-guidelines audit of #151's files, which no review round ran.

Screens still to build are built on Tread's components. They do not copy the
artifact's hard-coded mm and kPa, its missing tread age, its number format
that drops ".0" or its bare `<a href>` links. impeccable advises (CLAUDE.md's
precedence list): audit, critique, harden, adapt, clarify, polish and
optimize on each slice, and shape for 243's and 320's screens. `init` may run
once (U319). The `PRODUCT.md` it writes points at Confluence and `CLAUDE.md`
and copies neither. Never `document`, `extract`, `hooks` or `live`.

## Constraints every branch carries

A bug found on a branch is handled by its class (`docs/how-work-runs.md`, Which
bugs a branch fixes, U191). Set aside holds what is not a bug, and two kinds of
Minor nobody verified: one a fixer could not reproduce, and an `unrelated` one
whose board search found no ticket (the same section, U212).

The capture route's entry has three ceilings, JavaScript and CSS in gzip
bytes and fonts in raw bytes, each with 10% headroom over the figure it was
set from (U200, TYRE-474). A rise under a ceiling passes and shows in the
PR's "Capture bundle size" job summary, and the PR names the import that
grew the entry, so the growth is a decision, not an accident (U84,
ADR-0015). A change that would cross a ceiling moves its import behind
`React.lazy`, or raises the ceiling by hand with its reason
(`.claude/rules/web-capture.md`, The entry bundle).

BAC Transport is the acceptance fixture. Tests and demos type in Sandbox Fleet
(TYRE-80) and only browse BAC. On staging the fixture loads only as a
separately named demonstration tenant, never under the pilot tenant's id
(U92), and the suite never runs there. Production holds only the pilot
tenant, created at TYRE-321's live onboarding (U139).

## Blocked on people, not code

**The owner, on staging:** the phone checks, on Android Chrome and iPhone
Safari. TYRE-381's sign-in on a weak signal (comment 14137); TYRE-154's
install checks (#234, closed on 20 Nov with them owed, comment 14331); and
#282's photo button, which opens the camera, with a submit that goes
through while an upload is pending (TYRE-448 comment 14573). The staging
release log on Confluence page 10682399 stops at 000074 (v25); staging
itself is at 000081, migrated by its own deploys (#275, U280); production
took the same commit on 14 Dec (TYRE-321 comment 14717).

TYRE-243's email sender domain needs the platform domain, which the team
registers outside Jira.

**The owner, before a row starts.** The review has an answer ready for each,
on the ticket: which service sends the email about an urgent tyre (row 22),
where a tyre is that came back from a roadside supplier (row 24, TYRE-502),
what the phone says while it sends (row 27), and whether the office may type
the truck's odometer when a trailer is let go (row 40). One waits on its own run:
the words a person reads when something is refused (row 84). And the launch
date.

**BAC, before row 62:** whether it will use depot managers and technicians
from the first day. Before the readiness week: when its first trucks leave on
a Wednesday, because an inspection that is due holds the truck (U148,
TYRE-321).

**BAC, at onboarding:** whether it runs operating groups (TYRE-109, 366), its
keyed inspection sheets for the odometer load (TYRE-322, U293), and how many
paper sheets the backfill covers (TYRE-453).

Sponsor, commercial, IP and legal questions are handled by the team outside
the project; Jira carries codebase and infrastructure work only (owner,
29 Sep 2026).

**Parked post-POC.** TYRE-59, 60, 61, 73, 106, 214, 228 and 295 were closed
for the POC on 8 Oct 2026 and keep the label `post-poc`, so they can be
reopened after the pilot. Open with the same label, all at Low: TYRE-58,
114, 156, 157, 186, 187, 191, 210, 230, 232, 251, 253, 257, 258, 262, 264
to 268, 289, 296, 315, 337, 347, 393, 417, 428, 431, 451, 454, 511 and 550
(TYRE-97's open refactor proposals). Of these 58, 114, 156, 157, 186 and 268
have a place in the office redesign.

## Re-verifying this page

The method, so the next session can redo it rather than trust it:

```
gh pr list --state open                        # open review work
git log origin/develop --pretty=%s \           # keys actually on develop
  | grep -oE 'TYRE-[0-9]+' | sort -u
git merge-base --is-ancestor origin/main \     # main must be a develop
  origin/develop && echo ok                    # commit
```

Match against the board with a `statusCategory != Done` search, excluding the
`post-poc` label. A key present on `develop` and open on the board is a
candidate, not a conclusion. Read the ticket's definition of done and its
U147 comment before closing it: a key whose only commit on `develop` is the
one that homed it in a page like this one has been written down, not built.

The third command checks ancestry, not trees. `main` is the `develop`
commit production runs, so between promotions it sits behind `develop`'s
head and the trees differ; what must hold is that `main` is an ancestor of
`develop`. If it is not, a commit reached `main` some other way (ADR-0004).
If `origin/develop` is missing entirely, it was deleted by
`deleteBranchOnMerge`. Restore it from the head of its newest CI push run,
not from `main`, which would drop every commit not yet promoted:
`gh run list -R Rourke9001/TyrePlatform --branch develop --event push --limit 1 --json headSha --jq '.[0].headSha'`,
then `git push origin <that sha>:refs/heads/develop`, which is the owner's push,
with `TYRE_PROMOTE=1`. Ruleset 21929055 now refuses the deletion this guards
against (TYRE-473).
