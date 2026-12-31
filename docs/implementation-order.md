# Implementation order

What to run next, and what each job needs first. **Jira is the authority.** Where this page
and the board differ, the board wins and this page is wrong. A row says when a job runs. Its
ticket says what gets built.

A merged migration cites section B5 of this page. It is now in `docs/delivery-history.md`.

## The run queue

Launch the rows top to bottom. One job runs at a time in a checkout. A row can launch once
the row before it is handed over, unless its last column names that row: then that one
merges first.

A rule that data must keep is cheap before BAC's data exists and dear after it, so those rows
come early. The owner can change the order, but not what the last column says.

- **Launch** is the whole command. Several keys are a bundle of small fixes. A key that is not
  small drops out and the rest go on.
- **Carries** names the tickets that ride in the same pull request, with `Closes` for one it
  finishes and `Refs` for one that stays open. A "fold" is a ticket already Done on the
  board whose work lands here.
- **Before it starts** names what is not code: an answer, an ADR, a live step, or a row that
  must merge first.
- A key with more than one part launches again once its last pull request has merged.
- Each job deletes its own row on its own branch. The other rows keep their numbers.

### Before BAC starts

| # | Launch | Carries | Lane | Before it starts |
|---|---|---|---|---|
| 75 | `make pipeline T="TYRE-545 TYRE-548"` | a form left open past midnight; the build on each inspection | web, capture | none |
| 79 | `make pipeline T=TYRE-553` | none | database, API, web | none |
| 86 | `make pipeline T=TYRE-551` | 552: both change the deploy workflow | process | none |
| 85 | `make pipeline T=TYRE-549` | none | API, process | none |
| 57 | `make pipeline T=TYRE-514` | slice 4, one way to save, and first of all: a save that replaces something says what it replaces (five serious faults, comment 14913). Folds 159 and the retry card part of 187; closes TYRE-501's #280 MB-1 to MB-4 and #295 MB-1 | database, API, web | none. A large run: its hard cases are tried in the running app before the plan, and its spec takes the owner's look at one form in `/dev/design` |
| 30 | `make pipeline T=TYRE-462` | none. Three saves that are stored twice when the answer is lost come first (comment 14914). Rows 62, 64, 21 and 65 build their new routes with its key | database, API, web | row 57, in one pull request with it |
| 87 | `make pipeline T=TYRE-566` | the driver's first page stands still while it loads, and every small fault left from slices 2 and 3, in one go. Rows 63 and 66 build on it | database, API, web, capture | rows 57 and 30, in one pull request with them. Row 57 rebuilds the forms that some of the faults are in. A large run |
| 78 | `make pipeline T=TYRE-544` | none | database, API | row 30 |
| 61 | `make pipeline T=TYRE-521` | slice 5, plain names and a shorter menu | web | two or three people have tried the prototypes. A large run |
| 23 | `make pipeline T=TYRE-284` | slice 6, which trucks are late | database, API, web | none. Its spec names the read that hands out the on-time figures |
| 80 | `make pipeline T=TYRE-256` | none | database, API | none |
| 62 | `make pipeline T=TYRE-525` | slice 7, Today; 363 | database, API, web | **BAC's answer: will it use depot managers and technicians?** If it will, row 67 comes before the launch too. A large run |
| 29 | `make pipeline T=TYRE-464` | slice 11a | web, capture | a note on the Confluence prototype page is in its definition of done |
| 63 | `make pipeline T=TYRE-533` | slice 11b | web, capture | none |
| 64 | `make pipeline T=TYRE-358` | slice 8, tyre problems; the write functions of `app.exception` (ADR-0024); TYRE-501's #287 M2; TYRE-565 rides with it | database, API, web | none. A large run |
| 26 | `make pipeline T=TYRE-459` | its sites of the lock-mode change (comment 14643) | database, API | none. It and TYRE-105 in row 33 both restate `app.set_vehicle_status`; the second one rebases |
| 21 | `make pipeline T=TYRE-133` | slice 9, inspections and asking for them | database, API, web | row 26, which it builds on. A large run |
| 43 | `make pipeline T=TYRE-496` | the write functions of `app.fitment` (ADR-0024); its sites of the lock-mode change and the lock order comment (comment 14644); TYRE-515 | database, API | none. If it adds a constraint, the owner checks staging's and production's rows against it before the migration reaches them |
| 65 | `make pipeline T=TYRE-530` | slice 10, the truck page; 140 and 115, fold 141; TYRE-493's #262-2 | database, API, web | row 43, which changes the same functions. A large run |
| 66 | `make pipeline T=TYRE-535` | slice 11c; TYRE-501's #304 CR1 | web, capture, database | none |
| 22 | `make pipeline T=TYRE-243` | slice 2 of the ticket, notifications | database, API, web | none. Only sending the email waits, for the owner's word on the service (TYRE-513, comment 14763) |
| 24 | `make pipeline T=TYRE-320` | 502; fold 290 | database, API, web | the export ADR first; the owner's word on TYRE-502 |
| 27 | `make pipeline T=TYRE-465` | the audit's three capture slices: Review and Done, the photo notice, the keep above the sheet (comment 14641); the skipped photo (comment 14736) | web, capture | the owner's words for the sending state, asked at the spec |
| 28 | `make pipeline T=TYRE-466` | none | web, capture | a design choice that the spec settles |
| 31 | `make pipeline T=TYRE-468` | none | database | none |
| 44 | `make pipeline T=TYRE-490` | none | database tests | none |
| 48 | `make pipeline T=TYRE-467` | the write functions of `app.combination` (ADR-0024); its sites of the lock-mode change (comment 14645) | database, API | none |
| 49 | `make pipeline T=TYRE-489` | the write functions of `app.tyre_receipt` and the tyre price columns (ADR-0024) | database | none |
| 81 | `make pipeline T=TYRE-546` | none | database, API, web | row 49, which writes the rule for the price columns. One valuation-verifier pass |
| 82 | `make pipeline T=TYRE-504` | none | database, API, web | none |
| 33 | `make pipeline T=TYRE-123` | 120, 121, 244, 131, 113 and 105: the register batch, one migration and one valuation-verifier pass; folds 221, 360 and 310's item 2 | database, API | none. It merges before the measured window |
| 34 | `make pipeline T=TYRE-245` | 112: the suite PR; folds 246, 294, 316 and 375, 62's suite half and one assertion of 248 | database tests | none |
| 45 | `make pipeline T=TYRE-495` | the write functions of `app.retread_job` and `app.casing_valuation` (ADR-0024) | database, API | none. One valuation-verifier pass |
| 83 | `make pipeline T=TYRE-377` | only the button that turns a person off | database, API, web | none |
| 84 | `make pipeline T=TYRE-547` | none | web | the owner's yes to its words |

Then TYRE-321, the readiness week: driver training, BAC set up on production, and the 7-day
live run.

### After BAC has started

First the parts of rows 57, 64 and 65 that could wait, if they were cut off.

| # | Launch | Carries | Lane | Before it starts |
|---|---|---|---|---|
| 67 | `make pipeline T=TYRE-532` | slice 12, depots; 76 (a change to ADR-0006 rides in the PR); 268 | database, API, web | BAC's answers about its depots |
| 68 | `make pipeline T=TYRE-534` | slice 13, tyres | database, API, web | none |
| 69 | `make pipeline T=TYRE-536` | slice 14, deliveries and the retreader | database, API, web | none |
| 70 | `make pipeline T=TYRE-537` | slice 15, money and reports; 354 and 367; folds 362 and 355; 366 only if BAC runs two or more operating groups | database, API, web | row 24 |
| 38 | `make pipeline T=TYRE-377` | slice 16, people | database, API, web | row 83 merged |
| 41 | `make pipeline T=TYRE-243` | slice 17, fleet rules: slice 3 of the ticket, and 58's check | database, API, web | row 22 merged |
| 40 | `make pipeline T=TYRE-441` | 455: one spec | database, API, web, capture | the end of the four measured weeks, because it changes the driver's phone; the owner's word on whether the office may type the truck's odometer when a trailer is let go. 455 closes once its SRS row is in. It adds a trailer's distance up from its horses' odometers, and takes over from row 79 |
| 71 | `make pipeline T=TYRE-538` | slice 18, trailers changed on the truck; Rigs and Fitments retired | database, API, web | row 40 |
| 72 | `make pipeline T=TYRE-539` | slice 19, the driver's smaller faults | database, API, web, capture | the end of the four measured weeks, so that drivers have used the app for a month; row 28, which it builds on |
| 73 | `make pipeline T=TYRE-186` | slice 20, tidying up; 156 and 157. TYRE-443 closes with it | web, API | every row above |

### After the pilot

TYRE-214, which takes back the last change of a wheel and stays closed until then. TYRE-449.
TYRE-554, once the four measured weeks are over: its security check and its `renovate.json`
rule come first. Then 209 with 236, 227, 263, 311, 361 and 506, and the tickets labelled
`post-poc`.

### Not a pipeline run

Each waits on the owner or a live step.

- TYRE-381: the phone checks on staging (comment 14137).
- TYRE-398: a signed-in release step, written with a release.
- TYRE-438 and TYRE-498: done, and they close on the owner's word.
- TYRE-453: during the pilot, once BAC has keyed its sheets. The pilot does not wait for it.
- TYRE-493 and TYRE-501 collect what later runs add, and stay open.
- TYRE-510: the owner's go for the reset of the demonstration tenant on staging, then a check
  of its sign-ins.

### No place yet

For the owner to place: TYRE-499 (High), 559 (Medium), and 540, 541, 542, 558, 560, 561,
562, 563 and 564 (Low). TYRE-563 waits until production runs the release with TYRE-556.

## The pilot plan

**The launch date is the owner's to choose, and is open.** Rows 75 down to 63 are the same for
all three choices, so work can start before it is chosen.

| Choice | Runs | BAC is set up and starts | The four measured weeks open |
|---|---|---|---|
| Every row under Before BAC starts | about 42 | week of 8 Mar 2027 | about 15 Mar |
| **The same, without the three parts that can wait. Recommended** | about 39 | week of 1 Mar | **about 8 Mar** |
| Rows 75 down to 63, then rows 43, 48, 49, 81, 33 and 84 | 19 to 22 | week of 8 Feb | about 15 Feb |

The dates assume full-time work from Mon 4 Jan 2027 at the pace of 5 to 11 December, when 15
smaller rows merged. There is no slack in them, and each week later moves them a week.

- **How to know in time.** If rows 75, 79, 86 and 85 have merged by the evening of
  12 Jan, 8 March holds. If not, rows 34 and 44 go out first, because they change only the
  database's own tests, and the date is set again.
- **What waits until BAC has started,** each with a Must: TYRE-441 with 455 (FR-FIT-025), 76
  (FR-AUT-008), 366 (FR-DSH-011), the rest of 377 (FR-AUT-010), the last part of 243
  (FR-EXC-004, 005), and 354 with 367 (FR-ANL-007).
- **In the four measured weeks** no change to the phone merges, except a fix for a fault that
  loses, blocks or corrupts an inspection. With the smallest set, rows 27, 28 and 66 wait until
  they are over.
- **What the smallest set leaves out.** A worn tyre moved to another wheel still drops off every
  list. A controller asks for every inspection by hand. Nobody gets an email about an urgent
  tyre, and there are no reports. A wrong odometer reading stays, and turning a person off is
  not a button.

## The office redesign

The owner approved the plan of 20 slices on 24 Dec 2026. The decisions are on TYRE-517, comment
14726. Only language models have scored the pages, so a good score says that a page is worth
showing to people.

**What a run reads.** The ticket, then the files it names in
`docs/superpowers/specs/2026-12-office-redesign/`:

- `08-tread-rules.md`: how a page looks and speaks, by code (TK1, OF2). It wins over the other
  files here.
- `07-prototypes.md`: every page, what the build changes on the drawings, and what the last
  round still found. Read both lists with the drawing.
- `09-target-structure.md`: `Load` and `Save`. `sketch/` and `sketch-report.md` are the proof.
- `02-scorecard.md`: how today's screens score, and how to score a page again.
- `words.ts`: every word for a tyre, a problem, a place and a day. `panels.ts`: two repairs
  that the kit's panels need.
- `queries/`: the SQL that showed each fault. Never run one on staging or production.

The review's other files stay on the owner's PC until slice 20 is done. A code such as F8, MA-14
or AR20 is one of their rows, and the ticket repeats what its run needs.

Where a ticket is older than the review (TYRE-514, 284, 358, 133, 464, 377, 243, 441 and 186),
its comment of 24 Dec 2026 is the wider scope and wins over the description.

| Slice | What it gives | Ticket | Row |
|---|---|---|---|
| 1 | The rules settled on paper | TYRE-517 | none |
| 2 | No single slip does harm, and a dangerous tyre keeps its mark | TYRE-518; then 519, 520, 522, 523, 524, 526, 527 and 528 as one bundle | none |
| 3 | One way to read | TYRE-531 | none |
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

### Rules every slice carries

- Labels that separate measured from estimated stay beside the figure.
- The driver's flow gets no extra tap and no extra second. The one question before sending is
  the exception, and only when tyres are unread.
- A trailer of another depot behind somebody's truck is shown by its number, with "belongs to
  another depot", and no reading of it leaves the server. A trailer of theirs behind another
  depot's truck has a row of its own, which names that truck. The drawings show more than this.
  Slice 12 says who decides whether it stays.
- A new route that writes takes the key from TYRE-462, with its test: the same key twice writes
  once.
- Rows 64, 43, 45, 48 and 49 write functions that a later slice changes, so start from the
  version they leave.
- Never say or suggest that a tyre is legal, safe or roadworthy, or that a fleet's limit is the
  law, except in the notice that OR-LEG-002 asks for.
- impeccable advises. `08-tread-rules.md`, ADR-0015 and ADR-0020 decide. It may edit the slice's files
  and keeps its reports under `.impeccable`. Never run its `document`, `extract`, `hooks` or
  `live`. `init` may run once, and the `PRODUCT.md` it writes points at Confluence and
  `CLAUDE.md` and copies neither.

### Where to cut a large slice

A job is as large as one review can hold. Each cut leaves an app that works, so the planner can
take it or leave it, and each later part launches the same key again. The cuts of slices 4, 8,
9 and 10 are counted in the runs above, and those of 5 and 7 are not.

| Slice | First | Then | Can wait until BAC has started |
|---|---|---|---|
| 4 | Step 1 of the ticket: the four rules, in today's form hook | `Save`, and the forms folder by folder | Forms out of the table rows |
| 5 | The words, and no code on any screen | The menu, and adding a truck or trailer | |
| 7 | The read, the controller's page and the late list | The organisation admin's version, what drivers reported, and the pages for reports and spares | |
| 8 | The rules in the database, with row 22's part | The trucks with their problems, the proof, and taking or giving everything on a truck in one save | Marking several problems as fixed in one save, each with its own pressure, and ticks across trucks |
| 9 | Asking, taking back, and what drivers sent in | Schedules and the daily job | |
| 10 | The one read and the drawing, with today's forms opened from it one at a time | The swap, fitting and the odometer question | Moving tyres on the drawing, and the new columns in the list. Today's form stays until then, and TYRE-140 stays open with it |

## Waiting on people

**The owner, on staging,** on Android Chrome and iPhone Safari: TYRE-381's sign-in on a weak
signal, TYRE-154's install checks (comment 14331), and the photo button, which opens the
camera, with a submit that goes through while an upload is pending (TYRE-448, comment 14573).

**The owner, before a row starts.** The ticket has an answer ready for each: where a tyre is that
came back from a roadside supplier (row 24, TYRE-502); what the phone says while it sends (row
27); the words of the privacy page (row 84); and whether the office may type the truck's odometer
when a trailer is let go (row 40). And the launch date. **While row 22 runs:** which service sends
the email about an urgent tyre, and the domain it sends from. Only the sending waits for it.

**BAC, before row 62:** whether it will use depot managers and technicians from the first day.
**Before the readiness week:** when its first trucks leave on a Wednesday, because an inspection
that is due holds the truck (TYRE-321). **When it is set up:** whether it runs operating groups
(TYRE-109, 366), its keyed inspection sheets for the odometer load (TYRE-322), and how many paper
sheets the backfill covers (TYRE-453).

## Checking this page

Search the board for `statusCategory != Done`, without the `post-poc` label, and compare. A key
that is on `develop` and open on the board is a candidate, not a conclusion: read its definition
of done and its comments before you close it.
