# Pipeline usage: the lead carries less, the red team and verifier read less

Date: 2026-12-05. Ticket: TYRE-498. Status: draft for the owner's approval.
The scope is owner rulings U259 and U260 (5 Dec 2026, on the ticket),
from the TYRE-240 run's usage summed per agent (TYRE-498 comments 14429 and
14433). Builds on ADR-0023 and `.claude/commands/pipeline.md`.

## Intent

One large `make pipeline` run uses over a fifth of the owner's weekly
usage, so the week holds four or five runs (TYRE-498). The run time is
fine. The checks stay as they are. This design cuts what three agents read
or carry without taking anything from what they decide.

On the TYRE-240 run, at API list price ($224 in all):

- The lead (Fable) made 263 calls, its context reaching 563,112 tokens
  before auto-compaction, for $51. Every gate's full output, every wake's
  five values with their full `git status` and numstat listings, and every
  fixer report it typed out again stay in that context for the rest of the
  run, and each later call reads them again.
- Five verifiers cost $22. Each re-review read the tickets, their comments
  and the SRS again (`.claude/commands/review-pr.md` step 1), though the
  previous report already holds what they said.
- The red team's agent file tells it to check `docs/lessons.md`, about 31k
  tokens, which it reads whole.

## Goals

1. **Gate output goes to a file.** The lead reads a gate's exit code and,
   only when it is red, the log's last lines. A red gate's fixer gets the
   log's path.
2. **A timer wake's reads are one call.** One script prints the five values
   a wake compares, on one line, in the form the `Waits:` record keeps.
3. **A fixer writes its own report file** and replies with the path and its
   `STATUS:` line. The lead no longer types the report out again.
4. **The red team searches the lessons register** for what the plan relies
   on, instead of reading it whole (U259).
5. **A verifier on a re-review reads the previous report**, the spec and
   the owner answers its caller gives, not Jira and Confluence again
   (U259). The first review reads them as today, and writes what it found
   in force into its report, so the re-reviews still judge against it.

## Non-goals

- **A fresh lead after spec approval.** Dropped by U260: a run adds no
  owner step. Measured, it would have saved about $7 on TYRE-240
  (comment 14433).
- The implementer's and the fixers' own gate output, and the auditors' saved
  output. U259 scoped item 3 to the lead. The next run's measurement says
  whether they are worth a ticket.
- The models and effort levels (U205, U219, U258), the code review, the
  auditors, the stages and every owner stop.
- A 1-hour cache for teammates and subagents. Dropped by U259; the three
  cold calls after a wait on TYRE-240 followed the run's 5-hour usage limit
  (10:39Z to 12:00Z), which no cache lifetime spans.

## Anti-goals

- A check that sees less. Each change removes a re-read or a copy, never
  the source a decision rests on: the fixer still reads the whole log, the
  red team still reads every lessons entry its search finds, and a
  re-review's verifier still reads the spec and the owner's rulings.
- A new owner step (U260).
- A wake that misses a change the full listing would have shown.

## Constraints

- `.claude/hooks/gate-not-piped.sh` refuses a gate piped into anything. A
  redirect to a file is allowed, and the exit code the Bash tool reports is
  make's own.
- Each gate step stays in the foreground with a 600000 ms Bash timeout
  (docs/lessons.md, 2026-10-01).
- The lead gates on a terminal line, never on a file existing
  (docs/lessons.md, 2026-09-03 and 2026-11-09).
- `rg` on this host prints paths with backslashes, which Git Bash drops from
  an unquoted argument (`.claude/commands/pipeline.md`, Waiting for a
  teammate's message, step 1). The snapshot script owns that trap from now on.
- `.superpowers/` is gitignored, so `rg` needs `--no-ignore` to see a
  ledger.
- Every command the lead runs must match an allow rule in
  `.claude/settings.json`, or it prompts, and a prompt at every gate would
  be the owner step U260 rules out. The test gate's rule is exact,
  `Bash(VITEST_MAX_WORKERS=4 make test)`, so a redirect added to it may not
  match, and `tail` has no rule. `Bash(make:*)` and `Bash(rg:*)` are
  prefix rules. So every new command is a `make` target, as
  `make pipeline-wait` is, and the settings do not change.
- CI's `infra` job installs no `rg`, so a script its tests run uses
  `find` and `head`, not `rg`.
- Every new script has a test target in `make test` and in CI, as
  `pipeline-wait-test` has.

## Approaches

**Gate output.** (a) Redirect each gate command to a log in the state
directory, read the exit code, and on red read the log's tail with `tail`.
(b) A small script runs a gate step into a log and prints the tail only on
red, reached through `make`. (a) adds a redirect to the exact allow rule
for the test gate and a `tail` with no rule, so each could prompt; (b)
matches `Bash(make:*)` and is one call per step. Chosen: (b).

**Timer wake.** (a) One script that prints the five values. (b) The same
script also compares them with the last record and prints what moved. (c)
The wait timer prints the values when it exits. (b) moves the lead's
judgement into a script, which then needs the record format as an
interface; (c) ties a read to the timer, but the baseline and the shutdown
steps read the same values with no timer. Chosen: (a), with porcelain and
numstat printed as a line count and a short hash, so equal output prints
equal text and the lead compares two lines.

**Fixer reports.** (a) The fixer writes the file and replies with the path
and its `STATUS:` line. (b) The lead keeps saving replies but only the last
line. (a) is the verifier's existing pattern (Review loop step 3), and (b)
loses the report. Chosen: (a).

**Red team.** (a) List the register's entry titles and read the entries
that match. (b) Keep reading it whole. U259 chose the search.

**Verifier.** (a) A re-review reads the previous report instead of Jira and
Confluence. (b) It also reads Jira comments newer than the previous report.
(c) The first review's report carries a section of the sources in force,
which each later report copies forward, and a re-review reads that section
instead of Jira and Confluence. A verifier report records findings and
their evidence, not the rulings and requirements behind them (TYRE-240's
`review-1.md` says it checked the comments "through U254" and restates
none), so (a) alone would judge a re-review without them. A small-fix
bundle has no spec, and its definition of done lives only on its tickets.
Chosen: (c). On the manual path (`/review-pr <n> <level> from <sha>`) a
ruling made between two reviews lives on the ticket, so that form also
reads the ticket's comments newer than the previous report.

## The design

### 1. Gate output to a file

`scripts/pipeline-gate-log.sh <log> <command...>` runs the command with
its output in `<log>` and exits with the command's exit code. It clears the
outer make's variables from the command's environment, so the inner make
starts as a top-level `make lint` or `make test` does today, and the log
path never reaches a nested make. Green, it prints one verdict line naming
the log and the exit code. Red, it prints that line and the log's last 40
lines, since make stops at the first failing recipe and its error is at
the end. Either way it appends the verdict line to the log, so a call cut
off by the Bash tool's limit can still be judged from the log. Two Makefile
targets call it for the gate's two steps, with `LOG` held as data as T and
S are:

- `make pipeline-lint-log LOG=<log>` runs `make lint`;
- `make pipeline-test-log LOG=<log>` runs `make test` with
  `VITEST_MAX_WORKERS=4`.

Everywhere `.claude/commands/pipeline.md` runs the gate (Review loop, the
paragraph on the gate; Close a round, row F; Hand-over step 1), the lead
runs these two in the foreground, with the Bash timeout at 600000 ms, each
with its own log in `<state dir>` named by the short sha, the step and the
UTC time, so a second gate of the same head never overwrites a log a fix
input names. A step's result is its verdict line. A call that moved to the
background is waited for, never started again, and its verdict found in
the log with `rg`. The `Gate:` line gains the log paths. To apply the web
test timeout rule, when the tail does not show every failing test file,
the lead lists them with `rg -n` on the log for the failure lines.

The fix input (row F's `fix-<id>-gate-input.md`, Hand-over's `gate-fix.md`)
holds each failing command, its exit code, the log's path and the 40
lines, and tells the fixer to read the log itself. The CI fix already works
this way (`ci-<id>.log`).

`scripts/pipeline-gate-log.test.sh`, as `make pipeline-gate-log-test` in
`make test` and in CI, runs the script on stub commands: a green command
prints one line and exits 0 with its output in the log; a red one prints
the log's last 40 lines and exits with its own code; the refusals, and a
refusal for no command creates no log. It also reads each target's recipe
under `make -n`: `pipeline-lint-log` runs `make lint` and
`pipeline-test-log` runs `make test` with `VITEST_MAX_WORKERS=4`, and the
dry run starts neither and creates no log.

### 2. One script per timer wake

`scripts/pipeline-snapshot.sh <plan path>`, reached as
`make pipeline-snapshot PLAN=<plan path>` with `PLAN` held as data, prints
one line (named apart from `pipeline-wait`, the timer, so one is never
started for the other):

```
plan=<UTC time | absent> head=<sha> tree=<lines>:<hash> numstat=<lines>:<hash> ledger=<UTC time | absent>
```

- `plan`: `date -u -r <plan path> +%FT%T.%NZ`, or `absent`.
- `head`: `git rev-parse HEAD`.
- `tree` and `numstat`: the line count and the first 12 hex digits of the
  SHA-256 of `git status --porcelain` and of `git diff HEAD --numstat`. An
  empty output is `0:` and the hash of nothing.
- `ledger`: the time of the newest `progress.md` under `.superpowers/sdd/`
  whose first line names the plan's file name, found with `find` and
  `head -n 1`; or `absent`. With no `rg`, the backslash trap does not
  arise.

The lead runs it wherever the playbook reads those values today: the
baseline and each wake (Waiting for a teammate's message, steps 1 and 3),
and the records of Shutting a teammate down, steps 1 and 5. It writes the
line under `Waits:` as it is and compares it field by field with the last
record. A field that differs moved. For a teammate that failed (Shutting a
teammate down, step 1), the full porcelain and numstat listings are still
written once, since the owner may need them; the settling reads in step 5
compare the script's lines.

The lead runs inside `make pipeline`'s recipe, so every make call it runs
is a nested make, which prints `Entering directory` lines around its
output and inherits the launch's MAKEFLAGS. `scripts/pipeline.sh` clears
MAKEFLAGS, MFLAGS and MAKELEVEL before it starts the lead, so the lead's
make calls run as top-level makes, and its launcher test pins that.

The script refuses with exit 2 and a usage line when it gets no argument or
more than one, and exits 1 when it is not run inside a git work tree. It
also exits 1 with no line when a git call it makes fails, such as on a
corrupt index or an unborn HEAD, leaving git's message on stderr, since
the hash of a failed call's empty output would read as a clean tree.

`scripts/pipeline-snapshot.test.sh`, as `make pipeline-snapshot-test` in
`make test` and in CI, plants a git repository and checks: a missing plan
and ledger print `absent`; a plan file prints its time; a new commit
changes `head`; an edit changes `tree` and `numstat`; two runs on an
unchanged tree print the same line; a ledger is found only when its first
line names the plan, and the newest of two is the one printed; a git call
that fails (a corrupt index) and a repository with no commit each exit 1
and print no line; and the refusals.

### 3. Fixers write their own report files

The fixer brief (`.claude/commands/pipeline.md`, The fixer brief) gains its
report path, `<reply path>`, which the lead fills with the file Close a
round names for that dispatch (`fixer-<id>-report.md`,
`fixer-<id>-gate-report.md` or a retry's file). The fixer writes its whole
report there, ending with its `STATUS:` line, and replies with only the
path and that same line. If the write fails, it replies with the whole
report, as the verifier does.

Close a round stops saving replies. The reply judged is still the latest
dispatch's, and row A's "no reply" becomes: no reply, a reply without a
`STATUS:` line, or a report file that is missing or does not end with the
reply's `STATUS:` line. A retry's file holding only its `dispatched` line is
still no reply: the retry fixer writes over it. When the reply carries the
whole report because the write failed, the lead writes it to the path, as
it does for the verifier.

On a resume there is no reply in hand. A report file whose last line is a
`STATUS:` line is then the fixer's reply, and one without such a line is no
reply. That gates on a terminal line, as the constraint asks, and a fixer
cannot still be writing once the session that dispatched it has ended.

### 4. The red team searches the register

`.claude/agents/plan-red-team.md` replaces "Check `docs/lessons.md` for every
tool or technique the plan relies on" with: list the entry titles with
`rg -n '^## ' docs/lessons.md`; read in full each entry whose title names a
tool, command, technique or failure mode the plan relies on or could hit; then
search the file (`rg -n -i -F '<name>' docs/lessons.md`) for every tool,
command and technique the plan relies on, whether or not a title names it, and
read each further entry the search finds. Never read the register end to end. CLAUDE.md asks the same
of the SRS.

### 5. A re-review's verifier reads the previous report

**The first review writes what is in force.** A review with no previous
report reads the tickets, their comments and the SRS IDs as today, and its
report (`.claude/commands/review-pr.md` step 5) holds a section
`## Sources in force`:

- each key's definition of done, quoted from its ticket, every item kept;
- each owner ruling on the tickets that bears on the change, as its
  U-number and one line;
- each SRS ID the spec or a ticket cites, with one line on what it
  requires.

The lead counts the report's class words, so a class word inside a quoted
line is written as its meaning in brackets, and the section's paths do not
count toward the `Scope:` line. The section comes just before the
cited-file list, which gets its own heading, `## Cited files`, so the
section has an end and `Scope:` stays the report's last line, which the
lead reads. The lead's step 4 skips from one heading to the other, and
`/design-audit` reads the findings as before.

**Each later report carries it forward.** A review that has a previous
report (a verifier whose caller gives one, or `from`) copies that report's
section into its own, adding each owner answer its caller gives and, on
the manual path, each ruling in a newer comment.

**A re-review reads it instead of Jira and Confluence.** Step 1, for a
review with a previous report: read the previous report, its Sources in
force, the spec (a bundle has only its small-fix plan) and the owner answers
the caller gives, and keep reading the repo files step 1 names. Do not read
the tickets or the SRS again. A finding that rests on a ticket line or an
SRS ID the section lacks may be looked up by that ID alone. With `from` on
the manual path, also read the ticket comments created after the previous
report was written, for a ruling made since.

A previous report from before this change has no such section. A re-review
that finds none reads the tickets and the SRS as a first review does and
writes the section.

The pipeline's verifier prompt (Review loop step 3) already passes
`Previous report: <path>, or none` and the owner answers, so it changes
only by naming the section.

## How we will know it worked

- `make pipeline-snapshot-test` and `make pipeline-gate-log-test` pass and run
  in `make test` and in CI.
- `make check` exits 0.
- The next large run is measured with `make pipeline-usage`, and its table
  goes on TYRE-498 beside TYRE-240's. Expected: the lead's calls, peak and
  reads fall; re-review verifier rows fall; the red team's reads fall.
  U258's effort column is read from the same table.

## Left to the builder

- The wording of each playbook edit, within `docs/comments.md`'s Prose
  rules.
- Whether the two scripts are bash or Node. The other pipeline scripts are
  bash.
- Where in `.github/workflows/ci.yml` the new test steps go, beside the
  other pipeline test steps.

## Lead's calls

These settle the builder check's questions (5 Dec 2026).

- Gate commands as `make` targets over one script, so they match
  `Bash(make:*)`, the settings do not change, and the script is tested on
  stub commands.
- Sources in force carried in the reports: it keeps U259's no re-read and
  the anti-goal's "still reads the owner's rulings" both true, a bundle's
  definition of done included.
- A lookup by one ID is allowed on a re-review: a ban would judge a new
  finding without its source.
- A fixer's report file ending in a `STATUS:` line is its reply on a
  resume.
- 40 lines of a red log's tail: make stops at the first failing recipe, so
  its error is at the end, and the fixer reads the whole log.
- A 12-hex-digit hash: two listings that differ by chance in 48 bits is
  not a risk worth a longer line.
- No ADR: these change how the playbook reads and records, not how the run
  is built. U259 and U260 are on the ticket.
