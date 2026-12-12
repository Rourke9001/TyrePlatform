# Implementation order

Re-verified **11 Dec 2026** against `develop` @ `490c75d7` and the board:
every open ticket without the `post-poc` label was listed against the
queue, and the PRs merged to `develop` from 29 Nov were read for steps
owed after the merge. The plan is the pilot audit's of 21 Oct 2026
(TYRE-452, U145 to U147), cut into one-week sprints on 29 Nov (U256).
Pilot builds 1 and 2 merged from 5 to 11 Dec. **Development pauses from
14 Dec 2026 until January 2027** (U296): the order below stands and the
sprint dates do not (The pilot plan).

**Jira is the live authority.** This page exists so a session working in the
repo can see the shape of the queue without leaving the codebase. Where this
page and the board disagree, the board wins, and the disagreement is a bug in
this page. Re-verify before trusting anything below; the method is at the
end.

A sprint here is a sequencing claim, not a scope claim. Each ticket's own
definition of done, and the U147 comment on it, govern what gets built.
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
  and the launch ticket has a "Run queue" comment that restates it. The PR
  body carries a `Closes` line for each carried key. Close-out acts only on
  the keys a PR names, so check the carried keys after the PR merges. A
  "fold" is a ticket that is Done on the board whose work lands here.
- **Before it starts** names what is not code: an ADR, an answer or an asset
  from the owner or BAC, a live step, a row that must merge first.
- A key with more than one PR, as TYRE-243 has, launches again only once
  the owner has deleted its state directory under `.superpowers/sdd/` and
  its merged branch (`/pipeline`, Before anything, step 3).

Each heading below is a one-week sprint on the board, named the same. A
sprint holds its rows' launch keys and carried keys. TYRE-243 sits in the
sprint of its first PR and moves forward with each later one.

**Before build 3: the weekend of 12 and 13 Dec 2026** (U297, U299). The
design audit candidates, the open Minors and the architecture audit's gaps
go first, so sprint 3's new forms and reads are not built on a mechanism an
audit is about to replace. Merge #297 first, so each run's branch carries
this list.

The `/design-audit TYRE-493` session ran on 12 Dec, report only, on three
candidates (TYRE-493 comments 14627 and 14640). Its Replaces are placed by
U306 to U309:

- **B:** a manager form's outcome and focus when a refetch swaps or unmounts
  it. TYRE-514, a large ticket, is row 57, before row 21 (U306).
- **C:** the unit row's lock order. The order stands; the lock mode changes,
  and each of rows 26, 43 and 48 carries its own sites (U307).
- **A:** how capture reports an outcome. Three slices join TYRE-465's spec
  in row 27, and `key={vehicleId}` on the capture route rides row 51 (U308).
- A tyre removal with no depot scope check, met on the way, is TYRE-515 and
  rides row 43 (U309).

Then the rows, top to bottom. Each is worth having on its own, so the list
can stop at any row. Read `/usage` before each launch: the weekly limit
resets on Monday at 01:00 SAST.

| # | Launch | Carries | Lane | Before it starts |
|---|---|---|---|---|
| 52 | `make pipeline T=TYRE-507` | none: the request log, the recover middleware and the API error alert | API, infrastructure | none. Its alert's platform apply on staging is a release step on the PC |
| 53 | `make pipeline T=TYRE-509` | TYRE-244's odometer half, if the spec confirms it (comment 14631) | database, API | none. One valuation-verifier pass only if the spec touches a money path |
| 51 | `make pipeline T="TYRE-501 TYRE-500"` | the lines of TYRE-501 left free to fix, and `key={vehicleId}` on the capture route (U308, comment 14642) | web, docs | the owner's dispositions of 501's lines (comment 14628), and the call on its F2. RM-2 is answered (U308) |
| 54 | `make pipeline T=TYRE-508` | none | CI, database | none |
| 55 | `make pipeline T=TYRE-510` | none | database, docs | none. Its reset runs on staging after the merge, on the owner's go |

TYRE-512's changes are merged (#298, U301 to U304), so every row above runs
on the amended pipeline. If a lead rules a red-team Critical or Important
into a ticket, refuse it: U191 says it is fixed on the branch.

**Pilot build 3.** Row 56 comes first: it settles the pipeline's open
questions (TYRE-513), because a change to the pipeline changes how every
later row runs. TYRE-512's comparison of the first large run on the amended
pipeline with TYRE-322 decides it (U305). A good comparison parks the
January list, and the row is the owner's rulings with no run. Row 57
follows it and comes before row 21, so sprint 3's new forms are built on
the form hook and the screen-owned dialog, not on the row form the audit
replaced (U297, U306).

| # | Launch | Carries | Lane | Before it starts |
|---|---|---|---|---|
| 56 | the owner's rulings on TYRE-513; `/ticket TYRE-513` in an owner-terminal session for anything ruled built | TYRE-499, 483 and 255 are ruled here | process | TYRE-512's comparison posted (U305) |
| 57 | `make pipeline T=TYRE-514` | folds 159 and the retry card part of 187; closes TYRE-501's #280 MB-1 to MB-4 and #295 MB-1 (U306) | web | none. A large run: its spec takes the owner's look at one form in `/dev/design` |
| 21 | `make pipeline T=TYRE-133` | none | database, API, web | none |
| 22 | `make pipeline T=TYRE-243` | slice 2, notifications; the `app.exception` write-list slice (U281) | database, API, web | row 9's state directory (`.superpowers/sdd/2026-12-06-pipeline-TYRE-243/`) deleted |
| 23 | `make pipeline T=TYRE-284` | none | database, API | none |
| 24 | `make pipeline T=TYRE-320` | fold 290 | API, web | the export ADR first |
| 25 | `make pipeline T=TYRE-354` | 363 and 367: the dashboard residuals PR; folds 362 and 355 | API, web, database tests | none |
| 26 | `make pipeline T=TYRE-459` | its sites of the lock-mode change (U307, comment 14643) | database, API | none. It and TYRE-105 in row 33 both restate `app.set_vehicle_status`; the second one rebases |

**Pilot build 4.** Rows 27 to 32 were raised after the 21 Oct plan. U173,
U180 and U188 say before the pilot for 462, 465 and 466; 464 and 479 have
only the board's Medium. Row 43 is placed before pilot data exists (Two
ordering rules); the owner can move it.

| # | Launch | Carries | Lane | Before it starts |
|---|---|---|---|---|
| 27 | `make pipeline T=TYRE-465` | the audit's three capture slices: Review and Done, the photo notice, the keep above the sheet (U180, U308, comment 14641) | web, capture | the owner's words for the sending state, asked at the spec |
| 28 | `make pipeline T=TYRE-466` | none (U188) | web, capture | a design choice that the spec settles |
| 29 | `make pipeline T=TYRE-464` | none (U178) | web, capture | a note on the Confluence prototype page is in its definition of done |
| 30 | `make pipeline T=TYRE-462` | none (U173) | database, API, web | none |
| 32 | `make pipeline T=TYRE-479` | none | process | none |
| 43 | `make pipeline T=TYRE-496` | the `app.fitment` write-list slice and its two EXCLUDE constraints (U281); its sites of the lock-mode change and the lock order comment (U307, comment 14644); TYRE-515, the removal's depot scope (U309) | database, API | none. If the fix is the exclusion constraint, staging's and production's fitment rows are checked for overlaps before its migration reaches them, a release step on the PC |

**Pilot build 5.** Database rows with no live step. They were grouped to
run from a cloud session while the owner was away (U256); the pause makes
that unnecessary, and they run from the PC like any other row.

| # | Launch | Carries | Lane | Before it starts |
|---|---|---|---|---|
| 31 | `make pipeline T=TYRE-468` | none (U189) | database | none |
| 44 | `make pipeline T=TYRE-490` | none (U238) | database tests | none |
| 48 | `make pipeline T=TYRE-467` | the `app.combination` write-list slice and its end-after-start CHECK (U281); its sites of the lock-mode change (U307, comment 14645) | database, API | none |
| 49 | `make pipeline T=TYRE-489` | the `app.tyre_receipt` and tyre price columns write-list slice (U281) | database | none |
| 33 | `make pipeline T=TYRE-123` | 120, 121, 244, 131, 113 and 105: the register batch, one migration and one valuation-verifier pass; folds 221, 360 and 310's item 2 | database, API | none. It merges before the measured window |
| 34 | `make pipeline T=TYRE-245` | 112: the suite PR; folds 246, 294, 316 and 375, 62's suite half and one assertion of 248 | database tests | none |
| 45 | `make pipeline T=TYRE-495` | the `app.retread_job` and `app.casing_valuation` write-list slice, with one open job per tyre (U281) | database, API | none. One valuation-verifier pass |

**Pilot build 6**

| # | Launch | Carries | Lane | Before it starts |
|---|---|---|---|---|
| 35 | `make pipeline T=TYRE-140` | 115; fold 141 | web | none |
| 38 | `make pipeline T=TYRE-377` | none | API, database | none |
| 39 | `make pipeline T=TYRE-76` | none | database, API, web | none. An ADR-0006 amendment rides in the PR |
| 40 | `make pipeline T=TYRE-441` | 455: one spec (U162) | database, API, web, capture | none. 455's SRS errata paste blocks its close |

**Pilot build 7.** The rest of the week takes the tickets earlier runs
raised.

| # | Launch | Carries | Lane | Before it starts |
|---|---|---|---|---|
| 41 | `make pipeline T=TYRE-243` | slice 3, rule administration | database, API, web | row 22's state directory and branch deleted |
| 42 | `make pipeline T=TYRE-366` | none | API, web | only if BAC runs two or more operating groups |

**Not a pipeline run.** Each waits on the owner or a live step:

- TYRE-381: merged in #165. It closes on the device check on deployed
  staging, on Android Chrome and iPhone Safari (comment 14137).
- TYRE-438: merged as #231; staging's deploy identity was narrowed on
  19 Nov. It closes when production runs the same record at its next
  promotion (U241), before BAC onboards.
- TYRE-498: its measurement of a run on the Opus lead is posted (TYRE-322,
  comment 14625), so it closes on the owner's word.
- TYRE-321: the readiness week: driver training, BAC onboarded on
  production and the 7-day live run.
- TYRE-398: narrowed to a signed-in release step in
  `docs/runbooks/environment-release.md` (B35), written with a release.
- TYRE-493: candidates B, C and A are audited (12 Dec, above). It stays
  open for the candidates later runs add.
- TYRE-512: merged in #298. It closes when the next large run is compared
  with TYRE-322 on review rounds, Critical and Important findings found at
  review, and fix commits (its definition of done).
- TYRE-453: during the pilot, once BAC has keyed its sheets.

**Open with no place yet**, for the owner to place:

- TYRE-502 (Medium): what Return to stock records as the tyre's depot. It
  needs the owner's choice before row 24, whose depot reports read it, and
  its fix can ride row 33.
- TYRE-504 and 506 (Low): an odometer correction record and a raw insert
  naming a past inspection, both from #295. After the pilot.
- TYRE-469 (U189), Low.
- TYRE-501 collects the Minors that runs leave open; row 47 cleared its
  predecessor once (#278, U283).

## The pilot plan

**Paused 14 Dec 2026 to January 2027 (U296).** The owner took on contract
work; a run may still happen now and then, but the plan assumes none. The
order below stands. The sprint dates of the 29 Nov re-plan (U256) and its
measured window of 25 Jan 2027 do not, and nor does the cloud week of
28 Dec, which existed only because the owner was away from the PC.

Pace, for the estimate: Pilot builds 1 and 2 merged 15 rows from 5 to
11 Dec (#261 to #295), against the plan's 15 over two weeks. The 26 rows
left are larger on average, so the plan's five build weeks stay the
estimate. If full-time work resumes on Mon 4 Jan 2027, the week before
build 3 (below), builds 3 to 7 and the readiness week put the measured
window at about 22 Feb 2027; every week later moves it a week. Re-date the
board's sprints when the resume date is known. If the window has to open
earlier, the first rows out are 40, 39, 42 and 38 (TYRE-441, 76, 366 and
377).

A run during the pause can start from a cloud session on the
"TyrePlatform" environment, whose setup script gives each container
Postgres 16, `migrate`, Node 24 and the superpowers plugin (`docs/lessons.md`,
2026-11-29 and 2026-10-20). A cloud session has no Docker daemon, so
`make check` there runs the gates that need no Docker and the PR's CI is the
full gate (TYRE-497); CI runs on a pull request, not on a push to a session
branch. `make pipeline` cannot launch there yet (TYRE-499), and a row with a
live step needs the PC.

| Sprint | Rows | Unlocks | Waits on the owner or BAC |
|---|---|---|---|
| Before build 3 | rows 52, 53, 51, 54 and 55 (U297, U299); the TYRE-493 audit is done | Request logs and an API error alert; tyre rules out of Go; a migration check; the Minors; a reloadable demo tenant | the owner's calls on TYRE-501's lines and TYRE-502 |
| Pilot build 3 | 56, 57, then 21 to 26 | The pipeline's open questions settled; manager forms on one hook and a dialog; schedules and the daily tasks; notifications; coverage and compliance; H.1's reports and export | the owner's rulings on TYRE-513 (row 56); the export ADR (row 24) |
| Pilot build 4 | 27 to 30, 32, 43 | Capture's failure words and keypad; manager writes safe to retry; no overlapping fitments | row 43's overlap check on live rows before its migration reaches them |
| Pilot build 5 | 31, 44, 48, 49, 33, 34, 45 | An infinite submit time refused; the grant check's gap closed; money and dates right per tenant; the suite covering exceptions | none |
| Pilot build 6 | 35, 38 to 40 | Hardening; suspending a user; depot capture; the driver's trip tyre change | none |
| Pilot build 7 | 41, 42 | Rule administration; the tickets earlier runs raised | BAC's answer on operating groups (row 42) |
| Pilot readiness | TYRE-321 | Production migrated and promoted, BAC onboarded live (U139), driver training, the 7-day live run (M6) | the production steps (Blocked on people) |
| Measured window | | Agreement 11.2's four weeks on BAC's live fleet | |

The database lane takes the next migration number and suite section in
turn: the next free pair is **000081 and section 96** (11 Dec), taken by
whichever database branch is cut first.

TYRE-321's restore rehearsal (NFR-BAK-004, U147 B34) ran on 3 Nov: staging
restored to a point in time in about 8 minutes, every table matching, and
`docs/runbooks/restore-a-database.md` was written from the run. NFR-BAK-005
and 006 exclude a region-wide outage (U166, TYRE-321 comment 14113).

TYRE-453, the backfill of BAC's paper sheets (FR-IMP-009), lands during the
pilot once BAC has keyed its sheets; it is not a pilot gate (U147 A11).

### After the pilot

TYRE-449, Tread's per-device settings (C8). Also 209 with 236, 227, 255,
263, 311 and 361, and the `post-poc` tickets below.

## The Tread rework (epic TYRE-443)

Every route moved to Tread in #151 to #154 (U156, 26 Oct 2026);
`docs/delivery-history.md` records the stack. The design spec is
`docs/superpowers/specs/2026-10-26-tread-frontend-design.md`, ADR-0020
holds the capture rulings and the navigation rule, and ADR-0022 the
frontend layers. The epic stays open for:

- TYRE-449, after the pilot.
- The old Radix Select (`web/src/ui/legacy/`), which Dashboard's and
  Exceptions' filters keep until a Tread select keeps the combobox role.
  Until then not every route renders only Tread.
- A web-design-guidelines audit of #151's files, which no review round ran.

Screens still to build are built on Tread's components. They do not copy the
artifact's hard-coded mm and kPa, its missing tread age, its number format
that drops ".0" or its bare `<a href>` links. impeccable advises (CLAUDE.md's
precedence list): audit, critique, harden, adapt, clarify, polish and
optimize on each slice, and shape for 243's and 320's screens. Never init,
document, extract, hooks or live.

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
itself is at 000080, migrated by its own deploys (#275, U280).

**The owner, at production's next promotion.** Production is at 000058 and
`main` was last promoted on 20 Oct. `docs/runbooks/environment-release.md`,
Promote to production, holds each step; in order:

1. Promote a `develop` commit from before #275 first, migrated by hand to
   000073 or above. Before it reaches 000071, run #268's two read-only
   queries as `tyreadmin`.
2. The photographs' storage role (TYRE-152), in its order: migrate,
   deploy, platform apply, restart, then read the `photo store probe` line.
3. The daily job's steps (TYRE-371) and their rows on page 10682399.
4. Narrowing the deploy identity (TYRE-438, U241).
5. The migration job's platform apply (`id-tyre-migrate-prod`, TYRE-434)
   before the first promotion that carries #275. From then on each deploy
   migrates production first (ADR-0028).
6. The API error alert (TYRE-507): bring-up step 4's what-if and apply, from
   a commit that carries it, when no earlier step's apply has created
   `alert-tyre-api-errors-prod`; `docs/runbooks/environment-release.md`,
   The API error alert.
7. The production release row.

TYRE-152's, 268's, 434's and 507's steps belong to tickets that are Done, so this
list and the runbook are their only record until TYRE-321 carries them.
TYRE-243's email sender domain needs the platform domain, which the team
registers outside Jira.

**BAC, at onboarding:** whether it runs operating groups (TYRE-109, 366), its
keyed inspection sheets for the odometer load (TYRE-322, U293), and how many
paper sheets the backfill covers (TYRE-453).

Sponsor, commercial, IP and legal questions are handled by the team outside
the project; Jira carries codebase and infrastructure work only (owner,
29 Sep 2026).

**Parked post-POC.** TYRE-59, 60, 61, 73, 106, 214, 228 and 295 were closed
for the POC on 8 Oct 2026 and keep the label `post-poc`, so they can be
reopened after the pilot. Open with the same label, all at Low: TYRE-58,
114, 156, 157, 186, 187, 191, 210, 230, 232, 251, 253, 256, 257, 258, 262,
264 to 268, 289, 296, 315, 337, 347, 358, 393, 417, 428, 431, 451, 454
and 511 (TYRE-97's open refactor proposals).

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
