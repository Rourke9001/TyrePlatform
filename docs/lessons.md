# Lessons

Repeatable, avoidable mistakes — things that bit once and must not bite
again. This is a curated register, not a diary: an entry earns its place by
changing how we work next time. If it cannot be written as a rule, it is an
anecdote, not a lesson.

Entry format — keep each one to this shape:

```
## 2026-09-06 — `rg -rn` is a replace flag, and the corrupted quote looks like source

**What happened:** during the review sweep a lane quoted a source line as
`// n — the same direction the diagram above them reads.` and reasoned about
it. The file says `// plan view — …`. `rg -rn "plan view"` parses `-r n` as
`--replace n`, so every match is printed with the matched text swapped for
the letter `n`; counts and exit codes stay right, only the quoted line is
wrong, which is why it survived a self-check.

**The rule:** never stack `-r` into an `rg` flag cluster. Use `rg -n` (or
`rg --color=never -n`), and take any line you intend to quote from `sed -n`
or `cat -n`, never from a grep's output.

## YYYY-MM-DD — Title
**What happened:** one or two lines.
**The rule:** the behaviour that prevents a repeat, stated imperatively.
```

Newest first. An entry that merges several lessons is dated by its newest
one and names the older dates and tickets in its heading, so a citation by
date still finds it; each rule bullet carries its own source date.

An entry whose cause is gone is deleted, not kept as history: git holds the
old text (CLAUDE.md, Working with me; TYRE-484). Before deleting one, find
what cites it: `git grep -n -e "2026-08-31" -e "31 Aug"` for each date its
heading names, in both forms, and `git grep -n -F "<words of its title>"`.
Read every hit, because one date can head several entries, a citation can
wrap its date onto the next line, and a few cite the title alone. In the
same commit, update or remove each line that cites the entry, and drop a
rule in another file that rests only on it. A citation in a file that
cannot change, a migration already on `origin/develop`, stays as it is. A
citation that matches no entry here points at a deleted one, and
`git log -p -S "<yyyy-mm-dd or title words>" -- docs/lessons.md` finds the
commit that deleted it.

## 2026-12-13 - Review auditors dispatched together broke each other's database runs (TYRE-510)

**What happened:** review 0 dispatched `rls-auditor`, `append-only-auditor`
and `valuation-verifier` at once, as `/pipeline` Review loop step 3 reads.
Each ran `make db-provision-test` or `make db-reset` on the one local
cluster. One run's step 3 dropped and recreated `tyre_standin` while
another's step 17 was using it, which failed with `database "tyre_standin"
does not exist`, and two runs wrote the same log name in the shared
scratchpad. Each auditor re-ran clean, so no verdict was wrong, but a red
run read alone looks like a branch bug.

**The rule:** when more than one auditor is due, tell each one in its
dispatch not to reset or load the shared database, or dispatch them one
after another. A provision-test or db-reset failure that names a missing
database during parallel agents is a collision until a quiet re-run says
otherwise.

## 2026-12-11 - Turning `security_invoker` off on one view did not make a cross-tenant check fail (TYRE-503, #287)

**What happened:** to show suite check 93f fails first, a fixer set
`security_invoker = false` on `app.v_exception`, and separately on
`app.v_latest_reading`, then read as `app_login`. 93f still passed, because
each view reads through nested invoker views that still bind as `app_login`,
so no other fleet's row reached the read. Run as `postgres`, which bypasses
row security, 93f failed with Second Fleet's row.

**The rule:** to prove a cross-tenant check has teeth, run it under a role
that bypasses row security. Do not take one view's `security_invoker`
switched off as the fault; check 8b is what catches that one.

## 2026-12-10 - A compaction window set for the lead reaches every subagent (TYRE-498)

**What happened:** `--autocompact` reads as a setting for the session it
starts. On Claude Code 2.1.341 a `claude -p --autocompact 100k` session on
Haiku stayed near 40k tokens itself, while its subagent compacted again and
again at about 70k. `CLAUDE_CODE_AUTO_COMPACT_WINDOW` is documented to reach
subagents as well. In `scripts/pipeline.sh`, a 400k window compacts at about
367k, and 11 of the 17 red team dispatches from 5 to 10 Dec grew past that, so
each would have lost part of what it had read in the middle of its review.

**The rule:** never cap a run's context with `--autocompact` or
`CLAUDE_CODE_AUTO_COMPACT_WINDOW` in the launcher. To cap one agent, set
`autoCompactWindow` in its own agent file, which can only lower the window
that agent would have had.

## 2026-12-10 - A check that hangs on some runs and passes on others can be a plan chosen on half-refreshed statistics (TYRE-503)

**What happened:** CI's database job hit its 5 minute limit on most runs, each
time straight after check 92b, and a re-run sometimes passed. The last merge had
changed the view that hung, so its new join was blamed first. Two rewrites of
that join still hung. The cause was an older join in the same view. The suite's
own writes set off autoanalyze, and when it had reached only some of the tables
Postgres recomputed that join for every pair of readings. After a full `ANALYZE`
of the template the unchanged code hung in none of 6 runs, against 2 of 6.

**The rule:** first rule out what else was running (2026-09-29, A database
measurement). This entry applies when nothing was, the backend is on CPU and it
waits on no lock. Then:

- Do not re-run the job. Reproduce it in a throwaway container from CI's image,
  with `autovacuum_naptime` at 1 to 5 seconds and a `statement_timeout`.
- Keep each database that hung. Test every candidate fix on copies of them, with
  the unchanged code beside it.
- Never rebuild or analyse the template between the two. A run of passes counts
  only if the unchanged code hung in the same session.

## 2026-12-05 — A cold call in a run's transcript is not always a wait

**What happened:** measuring the TYRE-240 run (TYRE-498), the lead's two
cold calls were put down to the owner's wait at the spec stop, and that
claim went on the ticket as evidence for a fresh lead. The spec was approved
three minutes after its commit. One cold call followed the run's 5-hour
usage limit (a `rate_limit` reply at 10:39Z, the next real call at 12:00Z),
and the other was auto-compaction, the prompt falling from 563k to 172k
tokens. The implementer's and planner's cold calls after a wait were the
same usage-limit gap.

**The rule:** before naming why a call went cold, read the transcript around
it: an `isApiErrorMessage` reply with `error: "rate_limit"` before the gap
is a usage-limit pause, and a prompt that falls by more than half on the
cold call is a compaction. Only a gap with neither is a wait.

## 2026-11-29 - In a cloud session the suite runs on the container's own Postgres, and two settings fail it or fake a pass (TYRE-321)

**What happened:** with no Docker daemon (2026-10-20), the container's
Ubuntu Postgres 16 ran `make db-test`, `make db-test-privileged` and the Go
integration tests, all green. Two things fooled the first attempt. The
cluster's `timezone` is `Etc/UTC`, so check 56 failed on a server the
Docker image would have passed. And `go test` without the `TEST_*` URLs
skipped every integration test and still printed `ok`, httpapi in 0.04 s
against 25 s with them. The personal cloud environment "TyrePlatform" now
builds each fresh container with the cluster set up (port 5433, UTC, local
connections trusted, `tyre` created, left stopped), `migrate` at the
compose pin, Node 24, ruff and the plugins, and sets `PSQL_SUPER`,
`PSQL_APP`, `MIGRATE` and the three `TEST_*` URLs.

**The rule:** in a cloud session, run the gates through `make`
(`make check`, `make test`, `make db-test` and the rest), never the bare
commands. On the "TyrePlatform" environment `make db-up` and the targets
that depend on it (`db-reset`, `make test`, `make check`) start the
cluster when it is down, while `make db-test`, `make db-test-privileged`
and `make api-test` alone need it running (`make db-up` first).
`make api-test` and `make test` refuse the Go tests without their three
`TEST_*` URLs, while a bare `go test` still skips them and prints `ok`
(TYRE-497). On any other environment, copy its setup script's Postgres
steps (`get_environment` on "TyrePlatform" shows them) rather than set the
cluster up by hand.

## 2026-11-25 - A lock or a check inside a function did not hold a rule between rows, and each fix drew the next finding (TYRE-240, #255)

**What happened:** TYRE-240 held two rules about more than one
row (no two fitments of one position overlap; no movement dated
before the tyre's last) in plpgsql guards. Four reviews found
five gaps in that one mechanism: a concurrent open-and-close past
the check, an advisory lock that does nothing above READ COMMITTED
(https://www.postgresql.org/docs/16/applevel-consistency.html, 13.4.2),
a second reader of the tyre's last movement that disagreed with the first,
and a raw INSERT past all of it (TYRE-496). The repo already held the
right shape: `db/migrations/000033_fitment_functions.up.sql:25-28` and
the exclusion constraints in 000026 and 000060.

**The rule:** a rule about more than one row goes in the table: a UNIQUE or
EXCLUDE constraint, or for order a trigger whose check is a write to the
parent row (https://www.postgresql.org/docs/16/ddl-constraints.html, 5.4.1).
A guard function may choose the stamp and the words; it is never the only
thing holding the rule. When a review finds a race or a second route in a
check-then-write, do not add a lock inside the function. Stop and move the
rule to the table, and if that needs live rows checked first, say so at the
plan, not at the cap. Read the same fact from one place: before adding a
second reader of a tyre's or a position's history, `rg` for the first.

## 2026-11-17 - `/code-review` with no target read the whole PR, not the range its upstream set (TYRE-485, #223)

**What happened:** the re-review of PR #223's fix round ran `/code-review high`
in a worktree whose upstream was set to the round's `before`, as `/review-pr`
and `/pipeline` both did to limit a review to `<from>...HEAD`. On Claude Code
2.1.326 the fork printed the upstream's name and then ran
`git diff origin/develop...HEAD`. It returned eight items, none on a line the
round changed, and nothing in its reply said which diff it had read. The
reviewer caught it in the fork's transcript and read the two hunks by hand.

**The rule:** never limit `/code-review` to a range through the branch's
upstream. Pass the range as its target, both ends as full shas:
`/code-review <level> <from>...<head>`, as `scripts/pipeline-review.sh` and
`/review-pr` step 2 do. In a spike on 17 Nov 2026 (TYRE-488) the review
read the whole PR with no target and the upstream set, and read only the
range in three of three runs that named it. Never judge the diff a review
read by the files its items cite: a whole-PR diff holds the round's files
too, and four of those eight items cited one.

## 2026-11-14 - A routine kept the connector it was created with, so its Jira steps had no tool once the connector was re-added (TYRE-481, #217)

**What happened:** on 14 Nov the owner removed the claude.ai Atlassian
connector and re-added it on the v2 endpoint as "Atlassian MCP". TYRE-481
renamed the tools in `.claude/settings.json` and the red-team agent, and
nothing looked at the close-out routine. A routine stores its own connector
list, and this one still held `Atlassian-Rovo` at
`https://mcp.atlassian.com/v1/mcp`. PR #217's cloud close-out reported that
connector answering 404, and the repo's `.mcp.json` server refused by the
cloud proxy with 403, so the run had no Jira tool. It did the GitHub half and
posted a partial report, and a local session did the board.

**The rule:** when a connector is removed, renamed or re-added, read each
routine's stored connectors in the same sitting (the RemoteTrigger tool's
`get`, field `mcp_connections`, or the routine's own page) and give the
routine the new one. Renaming the tools in the repo is half the job. When a
close-out report says Jira was unreachable, check the routine's connector
before anything else.

## 2026-11-14 - A token set on a cloud environment never reached GitHub, so the control a spec rested on held nothing there (TYRE-473, TYRE-481)

**What happened:** TYRE-473's spec rested the cloud close-out's merge and
push control on a restricted `GH_TOKEN` set on the routine's environment,
on the strength of one docs line, with no probe in a cloud session. After
PR #215 merged, `make guard-check CLOUD=1` stopped at row 5: GitHub saw
the proxy's credential, which expires the same day; a REST merge call on
the merged #215 answered 200; and the ref write got the proxy's own 403.

**The rule:** before a spec rests a control on what a cloud session's
credential can or cannot do, run the probe in a cloud session and put its
output in the spec. A docs line or a local probe is not the proof. Probe a
merge only on an already merged PR, never an open one: a credential that may
merge answers 200 with the existing merge SHA, and one that may not answers
403. TYRE-481 did that: the cloud close-out runs with no token, `make guard-check
CLOUD=1` reads rows 1 to 3, the `gh` hook passes a cloud session, and
`docs/runbooks/github-access.md` step 4 says what holds a cloud session and
what does not.

## 2026-11-11 - A lead that ended its turn for a shutdown approval sat idle until the owner typed (TYRE-477, TYRE-478)

**What happened:** in TYRE-477's run the lead asked the planner, and later
the implementer, to shut down, and ended its turn to wait for the approval.
The planner's reached it about 30 minutes late, and the implementer's had
not come after 50; each time the lead moved only once the owner typed.
TYRE-478's spikes showed why. A teammate's message never surfaces during
the lead's turn. It is delivered after a turn ends, though not after every
turn end. A teammate that approves a shutdown leaves the team listing
within seconds, whether or not its approval reaches the lead.

**The rule:** never end a turn to wait for a shutdown approval. Wait in the
foreground on `make pipeline-wait S=30` and read the team listing, as
`.claude/commands/pipeline.md`, Shutting a teammate down, says. Before
ending a turn for any teammate's message, start the background timer
(Waiting for a teammate's message), so a late message costs minutes, not
the owner's attention.

## 2026-11-11 - A `C:/` folder on `PATH` in Git Bash is never searched, so a stub is skipped and the real binary runs (2026-11-10; TYRE-476, TYRE-477)

**What happened:** twice in the TYRE-476 run a subagent stubbed `claude` for
a probe and put the stub's folder on `PATH` as `C:/...`. Git Bash splits
`PATH` at every colon, the drive's included, so the stub was not found and
the real `claude` ran. On 10 Nov the red team started one real `claude -p`
review from a scratch folder (115 s, 0.46 USD). On 11 Nov a verifier started
five real `claude -p --model opus` reviews from scratch copies. The script's
bound, set to 30 s for the probe, ended four, and the verifier killed the
fifth, after about 970,000 input tokens, mostly cache reads. Neither run
touched the repo.

**The rule:** in Git Bash, never put a `C:/` path on `PATH`. Add a stub's
folder in POSIX form, `/c/...` or what `cygpath -u` prints, and assert that
`command -v <tool>` prints the stub before the first call. A brief for a
subagent that stubs a binary carries the same two steps.

## 2026-11-10 - Git Bash's grep without -U does not match a CR, so a CR check with it passes on a CR LF file (TYRE-476)

**What happened:** while TYRE-476's plan was checked in scratch, a test that
the review script's result file held no CR used `grep -q $'\r' file`. On Git
Bash it found nothing in a file whose lines all ended in CR LF, so a script
that kept the CRs passed. `grep -qU $'\r' file` found them. So did bash
reading the file (`c=$(cat file); [[ "$c" == *$'\r'* ]]`) and
`tr -cd '\r' < file | wc -c`, which counted every one.

**The rule:** never test for a CR with plain grep in a script that runs on
Windows. Read the file with bash, `c=$(cat file)` then
`[[ "$c" == *$'\r'* ]]`, or count with `tr -cd '\r' < file | wc -c`, or give
grep `-U`, and show the check red on a file that holds a CR before trusting
it.

## 2026-11-10 - TaskStop on a background `make api-run` leaves its API container running (TYRE-471)

**What happened:** twice an e2e step started `make api-run` as a background
Bash task and stopped it with `TaskStop`, which reported success, and the
API's `golang` container was still running on :8080 afterwards. The first
one (`cool_payne`) went unnoticed and served later e2e runs across reseeds
with a stale pool, the TYRE-92 failure (2026-09-03 entry); two later
`docker stop` calls on it were refused by the permission classifier. The
second (`elegant_darwin`) showed in `docker ps` after `TaskStop`, and
`docker stop elegant_darwin` stopped it.

**The rule:** after `TaskStop` on a background `make api-run`, run
`docker ps`. If a `golang` container still holds :8080, stop it by name with
`docker stop <name>`, and confirm
`curl -s -o /dev/null -w "%{http_code}" http://localhost:8080/api/me` prints
000. Never stop it by killing the PID `netstat` shows listening on :8080: that
PID is Docker Desktop's backend, and killing it stops the daemon (TYRE-491).

## 2026-11-10 — make check runs past the Bash tool's 600 s limit

**What happened:** `make check` on a TYRE-471 branch passed the Bash tool's
600000 ms limit while its last steps were still running, so the call moved to
the background and its exit code was never read. The web suite alone takes
about 176 s, and the build, lint and production checks add the rest.

**The rule:** run `make check` as its four parts, each a separate foreground
target with its own exit code and no pipe: `make hooks-install` first
(TYRE-473), then `make fmt`, `make lint`, then
`VITEST_MAX_WORKERS=4 make test`. Report each exit code. If `make test` alone
passes the limit, run its prerequisites one target per call.

## 2026-11-08 - A Go check in front of a Postgres cast passed texts the cast refuses (2026-11-07; TYRE-379, #166)

**What happened:** #166's stage 5 rounds 5 to 7 found one gap five times.
`uuid.Parse` reads a urn and other forms the `::uuid` cast does not,
`time.Parse` reads year 0000, which `::date` refuses with 22008,
`receiveTyres` sent four ids on with no check at all, `positiveIntParam`
parsed into a 64-bit `int` and passed a number past int4 to a `$n::int`
bind, and the receive `quantity` decoded into a Go `int` for an int4 cast.
A raw caller got the canned 422 that names no field, or a 500 for the bind,
beside comments saying Go's check prevents that.

**The rule:** a Go check that guards a cast does one of two things. Either
it accepts only texts the cast reads and sends them on, held to the cast by
a test over `pg_input_is_valid` (`castableUUID` and `isISODate`, held by
`TestPostgresReadsUUIDAgreesWithTheCast` and `TestDateChecksAgreeWithTheCast`).
Or it parses into a value no wider than the cast's type (`int32` for int4,
a uuid) and sends that value or its canonical text, never the caller's
(`optionalID` and `positiveIntParam`, 2026-11-07; the receive `quantity`,
2026-11-08). A key a function casts out of its own jsonb payload is the
function's to check, with `pg_input_is_valid`, refused by name, because a
raw call as the
app role never passes through Go (TYRE-469, 2026-11-08).

## 2026-11-06 - A fix's comment or message held for the reviewer's examples and was false outside them (#166, #167)

**What happened:** #166's round 3 took its review's refusal message and
tested it on the review's cases; round 4 found it false for `1e3` or `5.0`
into an `int64`, a cause round 3's own report had listed. #167's round 4
commit message, PR Decisions, three comments and TYRE-334 c14146 claimed
one context read through to Done; round 5 found a renewal paused offline
replacing it after Start.

**The rule:** before committing a comment, message or PR sentence that
makes a general claim, test it on inputs outside the reviewer's examples,
or narrow the claim.

## 2026-11-06 - Go 1.27 compiles encoding/json from its v2 files, so its top-level decode.go is not the decoder (TYRE-379, #166)

**What happened:** a stage 5 review agent on #166 cited `decode.go` and
`encode.go` for Go 1.27 behaviour and raised a bug that does not exist on
the decoder that runs. In the pinned image (Go 1.27.3) `JSONv2` is on by
default (`internal/buildcfg/exp.go`), both files carry
`//go:build !goexperiment.jsonv2`, and `go list` lists only the `v2_*.go`
files.

**The rule:** Go 1.27 builds encoding/json from its v2 files (`JSONv2` on
by default). For decoder behaviour, read the `v2_*.go` files and the
packages they build on: `v2/`, `jsontext/`, and `internal/` with its
`jsonflags`, `jsonopts` and `jsonwire` (`jsonwire` holds `ParseUint`,
which reads integer fields). Never read the top-level files that
`go list -f '{{.IgnoredGoFiles}}' encoding/json` names (`decode.go`,
`encode.go` and their v1 neighbours), and confirm the compiled set with
`go list -deps -f '{{.ImportPath}} {{.GoFiles}}' encoding/json`.

## 2026-11-05 - A client copy of a SQL rule drifted in every review round, however carefully its inputs were read (#167)

**What happened:** #167's stage 5 round 1 prescribed dividing FR-INS-033 by
`max(1, lastOdometerAgeDays)` "as DR-020's trigger does", but the trigger's
`GREATEST(1, ...)` binds a different pair (000021), and the same fix left
the FR-INS-020 projection on the browser clock. Round 2 found five defects;
its fix read the trigger's inputs first, and round 3 still found one. The
design audit of #167 (its section 2 is on TYRE-244, c14143) traced each
odometer defect to a second implementation, not a careless one.

**The rule (replaces this entry's first, which taught the next copy):**
when a client or Go check must agree with a SQL rule's verdict, SQL
computes the bounds and the date they hold for and serves them with the
read; the client compares the typed number with served numbers. A second
implementation is allowed only for a threshold compare (CLAUDE.md, Testing;
`warnings.ts`). A copy of row selection or calendar arithmetic is the
drift, however carefully its inputs were read (ADR-0022, Revisit when).
When review rounds keep landing on one mechanism, run `/design-audit` on it
before the next fix round.

## 2026-11-05 - `scrollWidth <= clientWidth` passes while a value spills past its tile's border (#167)

**What happened:** `sheetFit.spec.ts` asserted no tile overflowed by
comparing `scrollWidth` with `clientWidth`, and only on an empty sheet. A
grouped "1,200" pressure sat 8px past the tile at 360px and 0.7px past it at
390px. At 390 both widths read 84, since they round and count padding, so
the check could not see a spill even with the value typed.

**The rule:** to prove a value fits its box, type the widest value it can
hold, then compare the value element's `getBoundingClientRect()` with the
box's rect inset by its border. Never rely on `scrollWidth` alone.

## 2026-11-03 - A text-matching gate patched one finding at a time opens a new hole each round (#151, #162)

**What happened:** #151's colour gate was a regex scanner fixed finding by
finding, and stage 5 rounds 3, 4 and 5 each found a hole the previous
round's patch had opened. #162's merge and push guard repeated it: its
`192033b` fixed single-line quotes only, and stage 5 then found nine bugs
(commands after `then` or `env`, continuations, comments, `2>&1`, a PR
number in a variable). Each probe had been a form sessions write daily.

**The rule:** when a review finds holes in a gate that reads text, add every
probe from the review to the gate's test first and show each one red, then
make one structural change that reads the text the way its consumer does
(here, bash). Never patch per finding; rerun the whole case list after the
change, so a reopened case shows.

**Amended 2026-11-13 (TYRE-473):** ask the consumer first. The consumer of a
push is git and of a merge GitHub, so a `pre-push` hook, a ruleset and a
token without Contents write answer what a command would do; read the text
the way its consumer does only when no consumer can be asked. TYRE-473
replaced the guard with the `pre-push` hook, the `develop` ruleset and the
restricted token.

## 2026-11-03 - jq on Windows ends every line with a CR, so a multi-line command never matches a line exactly (TYRE-413)

**What happened:** `.claude/hooks/merge-push-guard.sh` (the guard TYRE-473
deleted; the rule below stands) drops a heredoc's
body by matching its closing delimiter line. Its test fed a command with
`<<'EOF'` ... `EOF`, and the delimiter never matched: `jq -r` on Windows
writes CRLF, so every line of `.tool_input.command` ended in a CR. Git
Bash's `$(...)` drops only the last one, so the single-line cases passed.

**The rule:** in a hook or script that reads text through `jq -r`, strip
CRs before comparing lines (`cmd=${cmd//$'\r'/}`), and give its test at
least one multi-line case.

## 2026-11-03 - jsdom and user-event ignore `inert`, so a Tab test passes against a focus leak (#158)

**What happened:** stage 5 on #158 found that Shift+Tab from the open
capture sheet landed on "Discard this inspection", hidden under the
sheet's opaque layer (WCAG 2.4.11). The fix marks everything outside the
layer `inert`. jsdom 30 does not honour `inert` when moving focus, and
user-event 14.6.4's `getTabDestination` filters only on tabindex,
disabled and visibility, so a `user.tab({ shift: true })` test reaches the
hidden button with or without the fix.

**The rule:** in vitest, test an `inert` fix by its mechanism: every
focusable outside the layer has `closest("[inert]")`, and nothing inside
it does. Prove the behaviour with real Tab presses in Playwright
(`e2e/sheetFit.spec.ts`), and watch that test fail without the fix
(2026-11-03).

## 2026-10-31 - A stacked branch's config taken whole at a rebase stop drops the base's rules, and lint stays green (#154)

**What happened:** #153's body told #154's rebase to resolve
`web/eslint.config.js` by taking #154's file and putting back three named
lines. #154's file was cut before #151's fix rounds, so taking it would
also have dropped develop's `domain/` and `format/` bans and an entry line.
A looser config refuses less, so every gate stayed green; only a diff of
the resolved file against develop showed it. In the same round,
`**/ui/legacy/**` was found never to fire inside `src/ui/`: an import ban
matches the import's text, and from there the kit is `./legacy/`.

**The rule:** at a rebase stop on a config or allowlist, keep the base's
file and add the branch's changes, then check that
`git diff origin/develop -- <file>` removes only what the branch meant to.
Prove a new import ban with a planted import from every depth it covers,
including the banned folder's own neighbours.

## 2026-10-26 - Importing a lazy route's stylesheet first does not load it first (TYRE-443)

**What happened:** to take the old kit's `ui.css` off the capture entry,
each manager route module imported it as its first import, on the theory
that a page's own sheet would then load after it, as it did when the kit
was global. The production build said otherwise. Vite 7 makes a stylesheet
shared by several lazy routes its own CSS-only chunk, and appends that
chunk's CSS after the importing chunk's own sheet, so the unit screen
loaded `unit.css`, then `ui.css`, then `fleet.css`. A session also loads
lazy sheets in the order it first visits their routes, so the same pair can
land either way round. `vite dev` injects in module order and hides this.

**The rule:** never let a rule in one lazy stylesheet beat a rule in
another by coming later. Where a page rule must win a tie against a shared
sheet, make it more specific. To check the order, read the preload list
after each lazy `import()` in the built entry (`__vite__mapDeps`), never
the source import order or `vite dev`.

## 2026-10-26 - A trigger's "not found" is not always another tenant's row (PR #148)

**What happened:** three BEFORE triggers in 000060 skipped their checks when
the row they judged was not found, reasoning that only another tenant's row
is unseen and the composite FK refuses it. A row an unreferenced
data-modifying CTE inserts in the same statement is unseen too, and the FK,
checked at the statement's end, finds it, so the checks were stepped round.
Two review rounds accepted the reasoning. The first fix raised the FK's
code on every not-found, and section 72c failed: a row naming another
tenant then met the trigger's 23503 before its table's policy.

**The rule:** a trigger that judges a referenced row refuses a not-found one
itself, with `ERRCODE = 'foreign_key_violation'` and `CONSTRAINT` set to the
FK's name, and only when the key `IS NOT NULL` and `NEW.tenant_id =
app.current_tenant_id()`, so NOT NULL still answers a NULL key and a row
naming another tenant still reaches its policy. Probe any such check
with `WITH x AS (INSERT ...) INSERT|UPDATE ...` where the CTE is not
referenced.

## 2026-10-22 - The format hook rewraps JSON outside web/, and no gate notices

**What happened:** on TYRE-326 an Edit to `api/internal/httpapi/refusal_codes.json`
rewrapped lines nobody touched. `.claude/hooks/format.sh` runs web's prettier
(`cd web && npx prettier --write`) on every edited `*.json`, `api/` included,
while `make lint` checks prettier only over `web/` (`npm run format:check`).
The hook changes the file and the gate that would flag it never looks there.

**The rule:** edit JSON outside `web/` from the shell, or revert the hook's
rewrap before committing, and check that `git diff` shows only your lines.

## 2026-10-20 - A cloud session has no Docker daemon and loads no project plugin (TYRE-445)

**What happened:** in a claude.ai cloud session, `docker` and `dockerd`
are installed but no daemon runs, so `make db-up`, `make db-test` and
`make check` fail at their first Docker call (`docker.sock`: no such
file). Starting `dockerd` from inside the session was refused as a
containment escape. In the same session, `ui-ux-pro-max`, enabled in
`.claude/settings.json` through `extraKnownMarketplaces`, never loaded:
no skill was listed and `~/.claude/plugins/installed_plugins.json` was
empty. Skills vendored under `.claude/skills/` did load.

**The rule:** in a cloud session, never start the Docker daemon from the
session: run `make check`, which takes its cloud path there by itself,
runs every gate that needs no Docker, and names each one it leaves to the
PR's CI (2026-11-29, TYRE-497). Start TyrePlatform cloud
sessions on the "TyrePlatform" environment, whose setup script installs
superpowers and `ui-ux-pro-max` at user scope; a fresh session there listed
both plugins' skills on 29 Nov. On any other environment, do not count on a
plugin; vendor the skill under `.claude/skills/` or run the ticket locally.

## 2026-10-20 - A merge's deploy that needs unapplied state is held by cancelling its queued run, and a re-run keeps the run id (TYRE-435)

**What happened:** PR #133's merged `infra/app.bicep` named
`kv-tyre-api-staging`, which only switch-over step 1 creates. Its queued
`develop` run, 39399161984, was cancelled before any job started (develop
runs are not cancel-in-progress, since a deploy cut mid-rollout strands
a half-applied release), steps 0 to 2 ran from the merge commit, and `gh
run rerun` deployed it green. The close-out routine had read the run as
`cancelled`, found no later push run and stopped: a re-run keeps the run
id and creates no new run.

**The rule:**

- When a merge's deploy would name Azure state that does not exist yet,
  cancel its `develop` run while it is queued, never once its deploy job
  has started. Then apply from the merge commit, after
  `git diff --quiet <reviewed head> HEAD -- infra` succeeds, and
  `gh run rerun` the same run id.
- When the merge commit's run reads `cancelled`, read its `run_attempt`
  and the attempt's job count
  (`gh api repos/Rourke9001/TyrePlatform/actions/runs/<id>/attempts/<n>/jobs --jq .total_count`)
  before deciding. While no later push run contains the merge commit, keep
  watching that same id for the full 60 minutes, because a re-run reuses
  it.

## 2026-10-19 - Text written through the Bash, Write and Edit tools is not always the text typed (2026-09-05, 2026-09-08, 2026-09-30, 2026-10-16; TYRE-101, TYRE-75, TYRE-346, TYRE-369, TYRE-435)

**What happened:** a heredoc written through the Bash tool is part of the
spawned command line, so a long one failed as `ENAMETOOLONG ... uv_spawn`
(2026-09-05, TYRE-101), and a heredoc holding another heredoc stopped
at the inner delimiter (2026-10-19, TYRE-435). Every doubled backslash
typed through Bash lost one, so a `sed` address matched nothing
(2026-09-08, TYRE-75). Suite section 67, spliced with `node -e` and
`String.prototype.replace`, lost a `$` from every `DO $$`, since `$$`
in a replacement string means a literal `$`, and `\echo` became `echo`
(2026-09-30, TYRE-346). The Edit tool decoded a typed `\u` escape for
U+00A0 into a raw invisible character in 000058, while a doubled backslash
and `\x` arrive as typed (2026-10-16, TYRE-369).

**The rule:**

- Write long files, and any content that itself contains a heredoc, with
  the Write tool, then run commands on the file. Reserve heredocs for short
  fragments, and after any heredoc write check the file's last line with
  `tail -1` before using it. If `uv_spawn` says `ENAMETOOLONG` and the path
  is plainly short, stop reading the path and look at the payload size
  (2026-09-05, 2026-10-19).
- Never spell a literal backslash as `\\` through the Bash tool.
  In a regex use a bracket expression, which survives because it holds a
  single backslash: `sed -n "/^[\]echo '== NN\./,/^ROLLBACK;$/p"`.
  Prove any such cut before trusting it: diff the extracted text against
  the section as it stands in the suite, because an empty cut piped into
  psql exits 0 and reads like a pass. For file content that must contain
  backslashes, use the Write or Edit tool rather than a heredoc
  (2026-09-08).
- Never type a `\u` escape into Write or Edit. Name the character by
  code point (`chr(160)` in SQL), or write the line through Bash. After any
  edit meant to add an escape, run `grep -nP '[^\x00-\x7F]'` on
  the file before committing (2026-10-16).
- Never splice SQL through a string `replace` or a quoted `-e` script.
  Write the new section to its own file with the Write tool and join the
  pieces by line number (`head -n`, `cat`, `tail -n +`), or use Edit. Then
  check `git diff` for `$$` and `\echo` before committing
  (2026-09-30).

## 2026-10-15 - psql does not interpolate a variable inside `-c` (TYRE-369)

**What happened:** the catalogue load was first drafted as `psql -v
tenant=<uuid> -c "SELECT set_config('app.tenant_id', :'tenant', true)"`.
psql sends a `-c` string to the server as written, so `:'tenant'` arrived as
text and failed with `syntax error at or near ":"`. The same statement read
from a file or from standard input is interpolated, which is why the form
looks right.

**The rule:** never expect `:'name'` to expand inside `-c`. Check the value
in the shell against a strict pattern and write it into the SQL, as `make
provision-catalogue` does with its uuid, or put the statements in a file
psql reads.

## 2026-10-12 - A routine's trigger filter and its Run now settings are not what the API or develop say (TYRE-412, TYRE-416)

**What happened:** the close-out routine's GitHub trigger, created with
RemoteTrigger `create_webhook_trigger` and a filter for merged PRs into
`develop`, came back without the filter and fires on every closed PR;
the API has no delete for a webhook trigger and does not show one
(TYRE-412). The TYRE-416 push probe, started with Run now, sat at a
permission prompt until the owner approved it on the session page, and
nobody was notified: Run now starts on `main` (the PR 53 run began at
main's head), whose settings then still asked before `git push`, which
`develop` allowed since U126. The run on #108's merge started with
`develop`'s settings.

**The rule:**

- Set and confirm a routine's trigger filters on its claude.ai routine
  page, never through the API. Never create a second trigger to correct the
  first: there is no delete, and both would fire (TYRE-412).
- Run now starts on `main`, whose settings lag `develop`'s between
  promotions. Test a routine with a real merge into `develop`, not Run now,
  whenever `main` does not yet carry the settings under test. Before adding
  allow rules for a routine's prompt, read the `ask` rules on the branch the
  run started on. Since the 20 Oct promotion (`d2bd08c`) `main` allows
  `git push` as well, so that particular prompt is gone (TYRE-416).

## 2026-10-11 — A failing Container Apps revision reads 100% traffic while the old one serves

**What happened:** during TYRE-79's red proof, `az containerapp revision list`
showed the new revision `d10-1-752c04b` at `trafficWeight` 100 and the
serving `c312-1-e055ae2` at 0, first while it was Activating and then after
it reached `ActivationFailed`. Every request was still answered by
`e055ae2`. In single revision mode the weight follows the template's
`latestRevision: true` at once, and traffic moves only when the revision is
ready, so the listing looks like the failed build took staging.

**The rule:** judge which build serves by what answers, `/readyz`'s sha and
revision through the FQDN, or by `latestReadyRevisionName`, never by a
revision's `trafficWeight` alone. `scripts/deploy-gate.sh` already requires
both.

## 2026-10-09 - Azure CLI flags drift, and a ticket's "staging is at N" was never read (TYRE-79)

**What happened:** a check script for the owner used `az postgres
flexible-server firewall-rule show -n <server> --rule-name <rule>`, written
from memory. The installed CLI takes `-s <server> -n <rule>`, and refused
the command. In the same pass, TYRE-368 said staging held migrations up to
000008. Reading `schema_migrations` showed version 1, because 000002 to
000008 reached git after the 21 Aug hand migration.

**The rule:** take every `az` flag for a script or runbook from `az <command>
-h` on the installed CLI, never from memory or an older doc. Read the live
state of an environment (`schema_migrations`, firewall rules, secrets)
before a spec plans around it, and record what was read on the ticket.

## 2026-10-02 - `az ad app update --set api.*` fails, and the admin center makes password users (TYRE-317)

**What happened:** during the CIAM checks, `az ad app update --id <tyre-api>
--set api.acceptMappedClaims=true` failed with "Couldn't find 'api' in ''"
and changed nothing. Separately, a test user created in the External ID
admin center ("Create new external user") was asked for its generated
password by the email passcode flow, never sent a code: the admin center
always writes a password user (`creationType: LocalAccount`, an
`emailAddress` identity), and a user keeps the method it was created with.

**The rule:** to change an application's `api` block, GET it with
`az rest`, edit the whole block and PATCH `{"api": <whole block>}`, then
read it back. Create a passcode user only through Graph, with no password,
`creationType` and `passwordPolicies` null and a `federated` / `mail`
identity (TYRE-317 comment 13468), never in the admin center.

## 2026-10-02 - A TanStack call count or refetch is read only after the render that proves it (2026-09-03; TYRE-92, TYRE-317)

**What happened:**

- 2026-09-03 (TYRE-92): a double-submit test asserted the `mutate` spy's
  call count straight after `fireEvent.click`, inside the click's own
  synchronous `act()`. It read `1` with or without the guard, because
  neither the guard nor its absence had run yet.
- 2026-10-02 (TYRE-317): a test that a 401 never unmounts the capture
  asserted straight after `client.refetchQueries()` in `act()`, and passed
  against a provider changed to drop the actor. query-core 5.101.4's
  `notifyManager` schedules observers with `setTimeout(0)`
  (`build/modern/notifyManager.js`, line 3), so the provider had not
  re-rendered yet.

**The rule:**

- A mutation call count proves nothing until the mutation has actually
  resolved. Assert after the success text renders
  (`await findByText(...)`), not inside the event's synchronous `act`, and
  confirm the assertion fails with the guard removed before trusting it
  (2026-09-03).
- After a refetch, assert only once the provider re-renders on it, with a
  `findBy` on what it derives from the new result (2026-10-02).

## 2026-10-02 - Parallel agents and worktrees share more state than they seem to (2026-08-26, 2026-09-03, 2026-09-09, 2026-09-23; TYRE-4, TYRE-92, TYRE-237, TYRE-180, TYRE-317)

**What happened:** a resumed subagent read a sibling's commit, made
under the repo's one git identity, as the owner working alongside it
(2026-08-26, TYRE-4). Two agents in one checkout swept each other's
staged files into a commit through the one `.git/index`, deadlocked each
waiting for the other's commit to `fleet.css` until one agent's hunks
went straight into the index (`hash-object`, `update-index`), and nearly
reset the database under a verifier whose report file existed before its
probes ended (2026-09-03, TYRE-92). Seven agents overwrote each other's
scratchpad files (2026-09-09, TYRE-237). Agent isolation "worktree"
cut worktrees three weeks behind develop, and a lane ran a green `make
check` there (2026-09-23, TYRE-180). `make db-up` in a worktree hit a
compose container-name conflict on `tyre-pg`, the fixed `container_name`
in `docker-compose.yml` (2026-10-02, TYRE-317). A subagent was refused
a report file (2026-11-03, TYRE-443).

**The rule:**

- When HEAD has moved unexpectedly, do not infer a concurrent human from
  the commit author: it is the same name either way. Ask the controller,
  or read the commit message and the ledger, which name the task that
  produced it. The caution is right, the inference is not (2026-08-26).
- When more than one agent shares a worktree, commit with
  `git commit -m "…" -- <paths>` (the message before the `--`, the
  pathspec after it), which takes the working-tree contents of exactly
  those paths and ignores the rest of the index. Never `git add` followed
  by a bare `git commit`. A file the commit is creating needs
  `git add -N <file>` (intent-to-add) first, or the pathspec matches
  nothing and the commit fails; intent-to-add stages no content, so the
  pathspec commit still takes the working tree and still ignores whatever
  a sibling has staged, and it is not the `git add` this forbids. Verify with `git show --stat HEAD` immediately afterwards, and if
  a commit has already swallowed a sibling's work, report it rather than
  rewrite history the sibling is still committing onto (2026-09-03).
- When two agents share one file in one worktree, name which one commits
  first; never tell both sides to wait for the other. If a deadlock happens
  anyway, write only your own hunks to the index, never commit or revert
  the sibling's working tree (2026-09-03).
- When agents share one database, gate a handoff on a terminal marker in
  the report (`VERDICT`), never on the file existing. Tell long-running
  reviewers to write incrementally, since a usage-limit cut loses an
  unwritten report, and tell everyone waiting on them what the last line
  is (2026-09-03). An Agent-tool subagent cannot write a report file: its
  hand-back is its only report, so keep its brief narrow enough that a cut
  loses little, and never ask it for a report file (2026-11-03).
  On 2026-11-09 (TYRE-470, Claude Code 2.1.319) general-purpose subagents
  wrote report files under `.superpowers/sdd/` with no refusal, so the
  2026-11-03 refusal is not general. Have a subagent write its file and also end its
  hand-back with a terminal line; gate on that line, and save the hand-back
  yourself when the file is missing (2026-11-09).
- Give every parallel agent its own scratch subdirectory in the packet
  (`scratchpad/<slice>/`), and have it record its baseline inside the
  report, not only in a file (2026-09-09).
- First thing in any agent worktree, run `git merge-base HEAD develop`. If
  it is not develop's tip, rebuild the branch onto develop before editing.
  The orchestrator re-checks the merge-base before trusting any lane's gate
  (2026-09-23).
- Run gates in a worktree as
  `COMPOSE_PROJECT_NAME=tyreplatform VITEST_MAX_WORKERS=4 make check`. A
  worktree's gate loads that branch's schema into the shared `tyre-pg`, so
  another checkout runs `make db-reset` before it next uses the database
  (2026-10-02).

## 2026-10-02 - oidc-client-ts bounds a request only when the timeout is passed per call, and then only until the headers arrive (2026-10-01; TYRE-317)

**What happened:** `renew()` called `signinSilent()` with no arguments, and
oidc-client-ts 3.5.0 then calls bare `fetch` with no abort signal, whatever
`silentRequestTimeoutInSeconds` the settings hold (2026-10-01). With the
timeout passed per call, `fetchWithTimeout` still clears its timer once
the headers arrive, and `response.text()` and `response.json()` then
wait with no signal (`dist/esm/oidc-client-ts.js` 685-706, 739, 784),
so a stalled body held the shared renewal, and every API call behind it,
until a reload (2026-10-02).

**The rule:**

- Pass `silentRequestTimeoutInSeconds` to `signinSilent()` on every call,
  never rely on the settings for it, and keep a test that the refresh
  request carries an abort signal (`web/src/auth/oidc.test.ts`). On a
  library bump, re-check that a request the design bounds still gets a
  signal before trusting a setting's name (2026-10-01).
- A library timeout that aborts `fetch()` bounds only the wait for headers.
  Bound the caller's wait yourself (the token store's `bounded()` in
  `web/src/api/token.ts`), and when checking a library's timeout, read
  where its timer is cleared as well as whether a signal is passed
  (2026-10-02).

## 2026-10-01 - Web tests failing in files the branch did not touch are the runner or the host first (2026-08-26, 2026-09-24; TYRE-4, TYRE-211, TYRE-317)

**What happened:** `npx vitest run` from the repo root resolved another
vitest from the wrong directory, and every file failed alike on `document
is not defined` (2026-08-26, TYRE-4). A `make check` left running while
the session sat idle was reaped for low host memory; the orphaned `make`
carried on, and vitest reported `Worker exited unexpectedly` on a branch
with no web change, again on 25 Sep (PR #81) with a backgrounded run
(2026-09-24, TYRE-211). Vitest 4.1's ~15 jsdom workers timed out a
different handful of tests each run on the 16-core host with 3.6 GB free,
and `VITEST_MAX_WORKERS=4 make check` passed (2026-10-01, TYRE-317).

**The rule:**

- Run the web suite through the project's own scripts from `web/`
  (`cd web && npx vitest run`, or `make check` from the root), never
  `npx vitest` from the repo root. When a run fails in files the diff does
  not touch, and fails the same way in all of them, suspect the runner's
  resolution and working directory before the code: check the reported
  vitest version against `package.json` first (2026-08-26).
- When vitest fails with worker exits and no assertion failure, read it as
  the host, not the code. Do not debug it and do not re-run it while memory
  is short. Re-run the whole `make check` when the machine is quiet, and
  quote that run as the gate. Run it in the foreground, in the parts the
  2026-11-10 entry lists, so an idle session never holds it (2026-09-24).
- On this host run the gate as `VITEST_MAX_WORKERS=4 make check`. When web
  tests time out in files the branch did not touch, cap the workers and
  re-run before reading the diff for a cause. Never raise a test timeout or
  add `maxWorkers` to `vite.config.ts` to get there: the limit is the
  host's, not the repo's. Here the workers ran and were too slow, where on
  2026-09-24 they exited (2026-10-01).

## 2026-10-01 - Down files restore state, not text, and one migration file is not the schema (2026-08-26, 2026-09-05, 2026-09-15; TYRE-4, TYRE-101, TYRE-252, TYRE-317)

**What happened:** a reviewer raised a `NOT NULL` from `000001_init.up.sql`
that 000011 had dropped (2026-08-26, TYRE-4). A typed `docker compose
run --rm migrate ... down 1` from Git Bash had its path rewritten by
MSYS, so nothing ran and the green `make db-test` after it read as a
round-trip proof (2026-09-05, TYRE-101). A planned down file restored
`app.check_measurement_ordinals()` from 000001's text, and `CREATE OR
REPLACE FUNCTION` would have reset the `search_path` 000043 pinned, at a
state section 8d never sees (2026-09-15, TYRE-252). Migration files moved
aside for a pre-000052 baseline came back through an unquoted Windows
temp-path glob that matched nothing, and `migrate down 1` reverted 000051
instead (2026-10-01, TYRE-317).

**The rule:**

- In a migration chain, the initial migration states what a column was,
  never what it is: later migrations relax and re-tighten. Before asserting
  a constraint exists, query the running database
  (`information_schema.columns` via `docker exec tyre-pg psql`), or at
  minimum grep the whole of `db/migrations/` for later `ALTER`s on that
  column. One file is never the answer (2026-08-26).
- A down file restores **the state the up migration found**, which is the
  initial definition plus every `ALTER` since, not the text of the
  migration that first created the object. Before writing one, grep the
  whole migration chain for the object's name and fold in what you find
  (2026-09-15).
- Prove a down file or a round-trip by catalogue, not by a suite run:
  execute `migrate down 1` and read back `schema_migrations.version` and
  the property the later migration set (`proconfig`, `prosecdef`, grants, a
  dropped function, a restored signature), then again after `up 1`. The
  suite cannot run at the down state, a green gate at the up state says
  nothing about it, and a green suite after a down/up that printed an
  error is not evidence (2026-09-05, 2026-09-15).
- Prefix any hand-typed `docker compose run` that passes a container path
  with `MSYS_NO_PATHCONV=1`. The Makefile's `MIGRATE` carries the
  workaround; a typed command does not (2026-09-05).
- Never prove a down file by moving its migration out of `db/migrations/`.
  Take the baseline from the catalogue before the up is applied (migrate to
  the prior version, query, then up), and before trusting a `down 1`, read
  the `NN/d name` line it prints and check it is the migration under test
  (2026-10-01).

## 2026-09-29 - `npm ci` can leave `node_modules` short, and the failure surfaces in a later tool (2026-09-23; TYRE-143, TYRE-180, TYRE-239)

**What happened:** `npm ci` beside a running Vite dev server deleted
`node_modules`, then failed with `EPERM` on the `esbuild.exe` the server
held open on Windows, and `make lint` failed on a missing `prettier`
(2026-09-23, TYRE-143). `npm ci` in a fresh worktree exited 0 without
`@radix-ui/`, and `make lint` failed with `no-unsafe-call` on an untouched
file (2026-09-23, TYRE-180). `TaskStop` on `npm run dev` left vite's
`node` child listening on 5173, found with `Get-CimInstance Win32_Process`
and stopped with `Stop-Process -Id` (2026-09-29, TYRE-239).

**The rule:**

- Never run `npm ci` in a checkout whose dev server is running. Run gates
  in a worktree with its own `node_modules`, or stop the server first. If it
  has already happened, run `npm install` (not `npm ci`) to put back what
  was deleted, then confirm `git status` shows no lockfile drift you did not
  mean (2026-09-23).
- After stopping a dev server, confirm the port is closed
  (`curl -s -o /dev/null -w "%{http_code}" http://localhost:5173/` prints
  000) before any `npm ci` or `npm install`, and stop a survivor by pid
  (2026-09-29).
- When `make lint`'s TypeScript-aware eslint fails on a file the branch
  never touched, check whether the failing import actually resolves
  (`node -e "require('./node_modules/<pkg>/package.json')"`) before reading
  the diff for a cause. If it does not, re-run `npm ci` rather than
  debugging the lint rule: a short-counted `npm ci` is a silent partial
  install, not a reported failure, and a package's absence surfaces as a
  type-resolution error two tools later (2026-09-23).

## 2026-09-29 - `toContainText` runs sibling block text together with no separator (TYRE-239)

**What happened:** a Playwright `toContainText` reads an element's text
content, which runs sibling block elements together with no separator: the
dashboard's open-exceptions tile read "...1911 urgent..." because its value
`<p>19</p>` sat directly before the qualifier. A digit-guarded regex
`/(^|\D)11 urgent/`, proved only against a hand-built string starting at
"11", passed there and failed on the real page.

**The rule:** when an assertion depends on what sits beside a figure, pass
`{ useInnerText: true }` (rendered text, one line per block) and prove the
assertion on the real page with a planted wrong value, never against a
string you wrote.

## 2026-09-29 - A database measurement counts only when taken alone, on a fresh reset, and attributed by pg_stat_statements (2026-09-16, 2026-09-17; TYRE-247, TYRE-257, TYRE-348)

**What happened:** three diagnoses blamed the planner, an index or the
change under test, and each time the cause was the run's surroundings. On
2026-09-16 (TYRE-247) a backgrounded `make db-explain` was still
running, and a `make db-reset` queued behind a `make db-volume` load and,
cancelled, left `schema_migrations` dirty. On 2026-09-17 (TYRE-257) one
`pg_stat_statements` run (`ALTER SYSTEM SET shared_preload_libraries`,
container restarted, all reset after) attributed every second: the
largest term was `refresh_governing_tread`'s seq scan (TYRE-259), and the
delta a foreign-key check's generic plan cached against an empty table,
not 000047's index. On 2026-09-29 (TYRE-348) the suite's rolled-back
inserts set off autoanalyze 35 s before a load, which then planned on
53-row statistics.

**The rule:**

- Nothing else touches the database while `make db-volume` or
  `make db-explain` is in flight, including a suite run, a second
  measurement pass and any subagent. Dispatch auditors before the load or
  after the measurement, never during, and check `ListAgents` before
  starting a run. `db-volume` holds one transaction for its whole load, so
  a concurrent `db-reset` blocks the entire database and then destroys the
  load when it unblocks. The Makefile's `db-reset` now runs with
  `ON_ERROR_STOP`, so a cancelled reset no longer leaves
  `schema_migrations` dirty; the rule stands (2026-09-16).
- When a timing looks pathological, the first question is what else was
  running, not what the planner did: confirm by re-running alone before
  diagnosing, because a plan that is identical cost for cost was not the
  thing that changed (2026-09-16).
- Load the volume state only as `make db-reset` immediately followed by
  `make db-volume`, with nothing that writes in between: no suite run, Go
  integration test or `make e2e`, since rolled-back inserts count toward
  autoanalyze too. When a load runs long, compare
  `pg_stat_user_tables.last_autoanalyze` with the load's start time, and
  `EXPLAIN` the suspect lookup under both versions on the same state,
  before blaming the change (2026-09-29).
- Before attributing a load or a query to a schema change, switch on
  `pg_stat_statements` with `track = all` and `track_functions = all`,
  reset the counters, run once, and read the nested statement totals and
  `pg_stat_user_tables` / `pg_stat_user_indexes`; that one run costs less
  than one wrong diagnosis. Inside a single-transaction bulk load, every
  plan the trigger chain and the RI checks cache is built against the
  statistics the table had when the transaction began, so interleave
  `ANALYZE` of the growing tables in the file (legal inside a transaction)
  before blaming an index. `make db-volume` runs `ANALYZE` after the load,
  which settles the plan `db-explain` prints, not the plans cached inside
  the load. A delta is only a delta between two runs taken back to back on
  the same box (2026-09-17).

## 2026-09-25 - A run on a database something else wrote to proves nothing: reset first (2026-08-27, 2026-09-01; TYRE-85, TYRE-97, TYRE-269)

**What happened:** two `make db-test` runs passed with a `TY009` defect
live, because suite section 24 planted its rows behind a bare `IF NOT
EXISTS` guard that a warm database skips (2026-08-27, TYRE-85). Eight
sections had that shape, two with their assertions inside the guard, and
one consumer (section 26 scheduling section 21's `t2veh3`) sat 400 lines
away, found only by a per-section cold run (2026-09-01, TYRE-97). A focused
`go test` failed two Appendix E pins on a database an earlier `make e2e`
had written, and passed after `make db-reset` (2026-09-25, TYRE-269).

**The rule:**

- A suite section that persists rows behind an existence guard is only
  exercised on a fresh database. Verify anything touching one with
  `make db-reset && make db-test`, never `make db-test` alone, and when a
  new constraint plausibly conflicts with existing fixtures, reset before
  believing a green run (2026-08-27).
- Before a focused Go or suite run, `make db-reset`. A red pin on a
  database another run has written to says nothing about the change; only
  the reset run counts (2026-09-25).
- A suite section stages its rows inside `BEGIN;`/`ROLLBACK;`, never
  behind a bare existence guard, and never puts an assertion inside the
  guard. Before wrapping an existing unwrapped section, `rg` every
  identifier it plants across the whole file, then wrap one section at a
  time with `make db-reset && make db-test` between: a green run after each
  is the attribution; a trace, from a person or an agent, is a lead. Keep
  the trailing `set_config(..., false)` reset when you wrap: a session GUC
  survives the rollback (2026-09-01).
- `make test`, and so `make check`, runs `db-reset` before `db-test`
  (Makefile, `test` target), which is the reason it is the gate and a bare
  suite or focused run is not (2026-09-25, 2026-08-27).

## 2026-09-25 — vitest stubs every CSS import to `""`, `?raw` included, unless `test.css.include` matches (TYRE-276)

**What happened:** `brandConfinement.test.ts` reads the app's stylesheets as
text with `import.meta.glob(..., { query: "?raw" })` to check which
selectors read a brand custom property. Before `vite.config.ts`'s `test`
block carried a `css.include` pattern, the glob found all eight sheets but
every one came back as an empty string, so the test failed on
`expected [] to include '.shell-wordmark'` rather than on the CSS content.

**The rule:** a test that reads a stylesheet as text needs a guard
assertion that it saw a known selector, not just that the glob returned
files. Without that guard, a config gap that stubs every sheet to `""`
passes silently, because an empty haystack also satisfies "found no
offenders".

## 2026-09-24 - A gate's verdict is its own exit code, never the status of whatever wraps it (2026-08-26, 2026-08-31, 2026-09-05, 2026-09-06, 2026-09-16; TYRE-4, TYRE-101, TYRE-250, TYRE-252, TYRE-303)

**What happened:** a failing gate read as green through `| tail` with
no `pipefail` and through a subshell ending in `echo` (2026-08-26,
TYRE-4); through `make db-test 2>&1 | tail -25`, which recurred on
2026-09-15 with docker down and this rule in context, so TYRE-250 made
it a hook (2026-09-05, TYRE-101); and through `gh pr checks 58 --watch
--fail-fast | tail -20`, which the hook does not match (2026-09-16,
TYRE-252). A passed `make e2e` read as failed because a trailing
`grep -c` exited 1 (2026-09-06). `gh pr merge 35` ended in `fatal: Not
possible to fast-forward` after the merge landed, on gh's local update
(2026-08-31). The hook refused a `go test -run 'A|B'` alternation as a pipe
(2026-09-24, TYRE-303).

**The rule:**

- Never judge a gate by the exit status of anything wrapping it: a
  pipeline, a subshell, a backgrounded compound. Write the status into the
  artifact and read it back from there:
  `make check > check.log 2>&1; echo "EXIT=$?" >> check.log`, then
  `grep EXIT= check.log`. Treat any agent that reports "exit 0" for a
  command containing a pipe as having reported nothing about that gate
  (2026-08-26, 2026-09-05).
- Enforced in part: `.claude/hooks/gate-not-piped.sh` refuses a piped
  `make`, `npm` or `go test` gate at PreToolUse (TYRE-250). `set -o pipefail`
  or an explicit `${PIPESTATUS[0]}` read is the way through, or run the
  gate unpiped and let its own status stand; read the output for the
  `make: *** … Error` line either way (2026-09-05).
- A gate is anything whose exit code you are about to believe, not the
  commands the hook can spell. `gh pr checks`, `gh run watch` and
  `gh run view` are gates the hook does not know: never pipe one. Redirect
  to a file and read the file, or put `set -o pipefail` first. Whatever the
  watch reported, re-read plain `gh pr checks <n>` before merging and
  require every row to carry a terminal state. A `pending` row means only
  that the watch stopped before that check finished, which `--fail-fast`, a
  dropped connection and an interrupted terminal all produce; in every one
  the run was never seen through (2026-09-16).
- A gate's verdict is the `EXIT=` line written to its log immediately after
  the gate, never the exit status of whatever ran last in the same command.
  Put diagnostics such as a match count before the `EXIT=` write or in a
  separate command, and read the log before believing a "failed"
  notification (2026-09-06).
- To run several Go tests by name, put `set -o pipefail;` first (the hook
  lets any command naming pipefail through), or run the package. Do not
  rewrite the regex to dodge the `|`, and do not weaken the hook to parse
  quotes: a false refusal costs one retry, and a missed pipe costs a green
  gate that never ran (2026-09-24).
- After any `gh pr merge` failure, check
  `gh pr view <n> --json state,mergeCommit` before concluding anything or
  retrying. gh's exit code covers the local housekeeping as well as the
  merge, and the two fail independently (2026-08-31).

## 2026-09-23 — A focusable SVG chart mark takes focus on mousedown, so a focus-driven tooltip sticks after a click (TYRE-238)

**What happened:** the PR #70 fix gave BandChart separate hover and focus
state so a keyboard user's tooltip survives the pointer leaving. A
`<g tabIndex={0}>` also takes focus when clicked, so a mouse user's tooltip
then stayed on the clicked bar after they moved away. jsdom does not focus
on mousedown, so every test passed; the whole-branch review found it.

**The rule:** when a chart mark's tooltip follows focus, suppress pointer
focus with `onMouseDown={(e) => e.preventDefault()}` on the focusable mark,
and test that mechanism (`createEvent.mouseDown`, assert `defaultPrevented`),
since jsdom cannot show the stuck tooltip.

## 2026-09-23 - A finding's premise about a tool, a library or the data is reproduced before anyone acts on it (2026-08-31, 2026-09-19; TYRE-36, TYRE-238)

**What happened:** a reviewer failed a task on a lint transcript missing a
period that eslint's formatter strips (2026-08-31). A review's premise that
the seeded `tread_bands` leave gaps was false, since `app.tread_band_list`
takes each upper bound from `lead(lower)`, so its regression test passed
before the fix; the same review found the money gate blind to a tagged
struct field its `--self-test` control lacked (2026-09-19, TYRE-36). PR
#70's review said `@radix-ui/react-select` throws on `value=""`; the
installed 2.3.7 shows the placeholder (2026-09-23, TYRE-238).

**The rule:**

- When a finding turns on how a tool formats its output, reproduce it
  before acting: a minute of running beats an hour of adjudicating, and a
  confident byte-level argument can still rest on a false premise about the
  tool. Ask reviewers to say out loud when a finding depends on such a
  premise (2026-08-31).
- Before writing the regression test, reproduce the finding's premise
  against the source or the running database, not against the review text;
  a test that passes before the fix is the premise failing, not the fix
  being unnecessary (2026-09-19).
- A gate's control carries the shape its real input has, tags and all, or
  the run proves only that the control fires (2026-09-19).
- Before a finding states what a dependency does, grep its installed `dist`
  under `web/node_modules` (or run it) and cite the line. Severity follows
  the behaviour you saw, not the behaviour you remember (2026-09-23).

## 2026-09-23 — A dev-only route written as `{x && <Route/>}` survives the production build and fails the capture budget (TYRE-238)

**What happened:** the gallery's `{Gallery && <Route/>}` emitted no chunk, yet
the minifier kept `null` in the route children and the entry went over budget.

**The rule:** a build-time-false JSX child still leaves a placeholder in the
children array (`!1`, or a kept `null` const). When a dev-only guard must
leave nothing, fold it into a sibling that exists anyway, so both branches
build to the same output. Prove a dev-only guard by the entry JS figure
`npm run bundle:check` prints, which must be the same built with and without
the guarded code. Never prove it by a missing chunk, or by the check
passing, since a leftover under the ceiling passes.

## 2026-09-19 — A control query on the admin connection reads a tenant-scoped function as empty, and passes (TYRE-36)

**What happened:** B7.2's inflation compliance test compared the endpoint's
band total against a control query run on the `admin` (postgres) connection:
`SELECT sum(reading_count) FROM app.inflation_compliance(...)`. The function
filters on `current_setting('app.tenant_id')`, which the admin connection
never sets, so the control returned 0 while the endpoint correctly returned
26. The test only failed because the endpoint was right. Had both been
broken it would have compared 0 to 0 and passed. The estate and exception
controls in the same file are safe for a different reason: they read views
with an explicit `WHERE tenant_id = $1`, and postgres bypasses RLS.

**The rule:** a control that reads a tenant-scoped function binds
`app.tenant_id` itself, in its own transaction (`set_config(..., true)`,
rolled back), and asserts the control is non-zero before comparing it to
what the endpoint returned. A control whose expected value could be the
empty answer is not a control.

## 2026-09-18 — An audit's drafted replacement comment drops requirement IDs (TYRE-260)

**What happened:** the repo-wide comment trim ran as read-only audits that
drafted replacement text per block, then executors that applied it. Every
executor, across all six slices, found drafts that had dropped a requirement
or ticket ID the original carried: about fifteen cases, from `NFR-USE-005`
in a dashboard test to `TYRE-80` in an e2e header to `BR-VAL-002` in a seed
generator's emitted comment. The drafts read well and passed the style
checker; the ID was simply gone, and shorthand such as `FR-INS-030a/030b`
had also stopped matching the second ID's token. The audits had been told
to preserve IDs and believed they had.

**The rule:** never accept a comment edit, hand-written or delegated, without
a per-file diff of the ID set against `HEAD` (the regex is in
`docs/comments.md`'s ID list plus `TY[0-9]{3}` and bare `D`/`U`/`Q`
numbers). Run it after the edit and before the gate, per file, because a
package-level union hides a loss that moved between files. A shorthand
range is two IDs written out in full.

## 2026-09-11 — PostgreSQL pulls up a no-FROM LATERAL and re-runs the resolver at every reference site (TYRE-41)

**What happened:** `app.v_exception` resolves `threshold_policy` and
`target_pressure` through `CROSS JOIN LATERAL` subqueries with no `FROM`,
which the planner pulls up and re-evaluates at every reference site: 878
resolver calls at 35 ms over the fixture's 53 readings, against 4 at 6 ms
once fenced. The result set is identical, so a correctness review sees
nothing. 000045's header then stated the rule as "more than one field",
which its own part F contradicts.

**The rule:** fence every LATERAL that calls a resolver with `OFFSET 0`, and
judge the need by whether the resolved row is referenced more than once, not
by how many fields come off it. The canonical rationale is the header of
`db/migrations/000045_exception_view.up.sql`; cite it rather than restating
the mechanism at each site.

## 2026-09-11 — A `now()`-stamped configuration plant does nothing against an as-at bound (TYRE-41)

**What happened:** a suite block planted `app.configuration` with
`effective_from = now() - interval '1 minute'` to shift
`reading_staleness_days`, then asserted against
`app.unit_inspection_status('2026-08-01')`. Nothing moved. The function
resolves its keys at the as-at bound, not at `now()`, and `app.config_for`
takes `effective_from` strictly before that bound, so a row stamped today is
simply not in force on a historical day. The plant read like a working setup
and the assertion failed for a reason that had nothing to do with the code
under test.

**The rule:** when planting `app.configuration` or `app.threshold_policy`
for a function that resolves at a historical as-at bound, stamp
`effective_from` before that bound, not a minute back from `now()`. Check
which instant the function resolves at before choosing the timestamp, and
say so in the block's comment so the next author does not undo it.
All three policy tables refuse a row dated before its own transaction
(000054, 000069), except a first row at `-infinity` under the table's rule:
plant `-infinity` where the tenant holds nothing it overlaps, ask at an
as-at bound after `now()`, or stage the row in `db/tests/005_privileged.sql`
with the trigger disabled, as P8 and P38 to P43 do.

## 2026-09-09 - A green comment check is a floor: it reads only the files it is given and catches only the phrasings it names (2026-08-26, 2026-08-27; TYRE-4, TYRE-82, TYRE-237)

**What happened:** `scripts/check-comment-style.mjs` flagged "used to have"
and passed "used to render" (2026-08-26, TYRE-4); run with no arguments it
read only `git ls-files` and passed two violations in untracked migrations
(2026-08-27, TYRE-82); and its first em-dash rule missed about twenty
dashes after a quote or bracket, which a plain `grep` found (2026-09-09,
TYRE-237).

**The rule:**

- Treat the comment gate as a floor, not a ceiling. Before closing a
  branch, read the comments the diff adds and ask of each whether it
  explains a constraint or merely narrates the edit; `/comment-audit` exists
  for this. Do not widen the checker's patterns to catch a phrasing you just
  hit: precision is the design, and a noisy gate gets ignored, which is
  worse than a narrow one (2026-08-26).
- A no-argument run proves something only about files git already tracks.
  When auditing new files, run `node scripts/check-comment-style.mjs <paths>`
  or stage them first. The PostToolUse hook `.claude/hooks/comment-style.sh`
  checks each file Write or Edit touches by its path, tracked or not;
  `make lint`'s no-argument run still does not see untracked files
  (2026-08-27).
- A gate for a character matches the character, then subtracts the one
  legal form (`strip` the quoted lone glyph before matching), never the
  other way round; the checker's em-dash rule now does this. After changing
  a checker, confirm it with the dumbest possible grep over the same files
  before trusting its zero (2026-09-09).

## 2026-09-08 — Dropping a policy's WITH CHECK weakens nothing, and an audited table refuses twice (TYRE-75)

**What happened:** a red proof for suite section 58g re-created
`app.composition_observation`'s policy with `USING` only, and the section
stayed green: a `FOR ALL` policy without `WITH CHECK` reuses `USING` for
writes. With `WITH CHECK (true)` the row landed, and the ADR-0014 audit
trigger's `app.audit_log` row, carrying the other tenant's `tenant_id`,
was refused by `audit_log`'s own policy with the same 42501, so an
`insufficient_privilege` trap could not tell the two apart.

**The rule:** to isolate a policy's WITH CHECK half, mutate it to
`WITH CHECK (true)`; omitting the clause is a no-op (`polwithcheck` stores
NULL and the executor falls back to `polqual`, which is why the catalogue
shape sweep still flags it). And on any audited tenant table, trap the
refusal's message text for the table under test —
`… for table "composition_observation"` — never the bare
`insufficient_privilege`, because the audit chain answers with the same
SQLSTATE from a different table.

## 2026-09-07 — A grant restored for a teeth proof trips the catalogue sweep first (TYRE-158)

**What happened:** to prove suite section 55 detects a landed write, a fix
wave re-granted `UPDATE ON app.tenant` to `app_rw` and ran `make db-test`
expecting section 55 to fail. Section 37b's catalogue sweep — which reads
`information_schema` for exactly that grant — stopped the suite twenty
sections earlier, so section 55's own detector never ran under the exploited
grant, and the implementer could only report "not disproven".

**The rule:** a behavioural probe of a grant or a policy sits behind the
catalogue sweeps that assert the same fact, so a teeth proof that restores
the privilege must run the target section standalone: cut the section from
its `\echo` banner to its `ROLLBACK;` and pipe it through
`docker exec -i tyre-pg psql -U app_login -d tyre -v ON_ERROR_STOP=1`. Expect
the section's own attributable FAIL line, then REVOKE and re-run the cut
section for its PASS before the full gate.

## 2026-09-05 — A control character in source passes every gate and turns `git diff` into "Binary files differ" (TYRE-101)

**What happened:** a template-string key separator was written as a literal
NUL byte. vitest, eslint, prettier, `tsc` and `check-comment-style.mjs` were
all green — the byte is a legal string character and a working map-key
separator, and no gate in `make check` looks at source bytes. Only `git diff`
refusing to render a hunk (`Binary files … differ`) gave it away. Committed,
it would have made every later diff and review of that file unreadable.

**The rule:** read `git diff --stat` before committing. A `Bin` line or a
`Binary files … differ` hunk on a text source file is a control character the
gates cannot see — find it with
`grep -nP '[\x00-\x08\x0b\x0c\x0e-\x1f]' <file>` (which leaves tabs, line
endings and the repo's non-ASCII punctuation alone) and replace it. Never use
a control character as a composite-key separator; pick one the domain's ids
cannot contain.

## 2026-09-05 - Windows hosts lie about their toolchain (2026-08-20; TYRE-101, TYRE-369)

**What happened:** `python3` on stock Windows is a Microsoft Store stub
that opens a browser, and Git Bash rewrites `/migrations` into a Windows
path (2026-08-20). A script comparing suite pin sections between `git show
origin/develop:db/tests/004_tests.sql` and the working tree reported three
untouched sections moved, because `subprocess.run(..., text=True)` decoded
with cp1252 and every section holding an em dash differed while pure-ASCII
section 7 looked clean (2026-09-05, TYRE-101). A `docker run -v` typed in
Git Bash with `$(pwd)` mounted a folder the container never saw (TYRE-369).

**The rule:**

- On this host, route every command through the Makefile, which already
  carries the workarounds (`PYTHON` detection, `MSYS_NO_PATHCONV`). When
  adding a new command, assume the host toolchain is hostile and pin the
  workaround in the Makefile, not in a shell history (2026-08-20).
- A `docker run -v` typed in Git Bash needs a Windows host path,
  `$(pwd -W)` or make's `$(CURDIR)`, because with `$(pwd)` the folder never
  reaches the container. List the mount before anything reads from it
  (TYRE-369).
- Never let `subprocess` or `open()` pick an encoding on this host: read
  bytes and `.decode("utf-8")` explicitly on both sides of any comparison
  (2026-09-05).
- Give any comparison script a control that reports what it found
  differing everywhere, not just in the range you care about: "three of my
  four pins moved and nothing else did" is the shape of a decoding bug, and
  the control is what makes that visible instead of alarming (2026-09-05).

## 2026-09-03 - An e2e failure in a spec the branch did not touch is the environment until shown otherwise (TYRE-72, TYRE-92)

**What happened:** four `make e2e` runs each failed a spec the branch never
touched, decisively `fitments.spec.ts` refusing a removal as predating its
fitment (TY012), because the `tyre-pg` container's clock drifted by up to a
second against the host; `hwclock -s` and a Docker Desktop restart did not
settle it (TYRE-72). `make e2e` against a long-lived `make api-run` failed
`admin.spec.ts` with `cache lookup failed for type` (XX000) and `cached
plan must not change result type` (0A000): the reseed re-creates schema
`app`, and the API's pgx pool kept its prepared statements (TYRE-92).

**The rule:**

- When an e2e refusal says a later event predates an earlier one, or a date
  step fails on a spec the branch did not touch, compare the container
  clock to the host before opening the code. The container's busybox `date`
  prints `%N` literally, so ask Postgres for the instant instead:
  `docker exec -i tyre-pg psql -U postgres -d tyre -Atc "select extract(epoch from clock_timestamp())"`
  against the host's `date -u +%s.%N`, a few times. A jitter of tenths of a
  second between samples is the WSL 2 VM clock, seen after a PC restart;
  take CI's Browser smoke job as the e2e line and say so in the PR
  (TYRE-72).
- Restart the API immediately before `make e2e`, every time, and never
  reuse one that has already served a query: one warmed request is enough,
  and the first reseed is as dangerous as the fifth. When a spec you did
  not touch fails with a generic "could not be added"/"could not be saved"
  fallback, read `docker logs` on the API before reading the spec: a `0A000`
  or `XX000` there means the process predates the schema it is querying,
  not that anything in the branch is wrong (TYRE-92).

## 2026-09-03 — A gate run in the background ends a subagent's turn before the result exists (TYRE-72)

**What happened:** an implementer subagent started `make e2e` and later
`make lint` with `run_in_background` and then had nothing left to do, so its
turn ended and it reported the task with the gate still running. Its report
described a run it had never seen; the orchestrator had to resume it twice by
message to collect the real result.

**The rule:** inside a subagent, run `make check`, `make lint`, `make db-test`
and `make e2e` in the foreground and wait for them. Backgrounding is for the
orchestrator, which stays alive; a subagent's turn is over the moment it has
no foreground work, and a gate it did not wait for is a gate it did not run.

## 2026-09-03 - A calendar date is not an instant, and the tenant's day runs ahead of UTC's (2026-09-01; TYRE-91, TYRE-92, TYRE-93, TYRE-121)

**What happened:** `app.receive_tyres` stamped events at
`received_date::timestamptz`, midnight, which outruns `now()` east of
UTC, so a disposed tyre stayed in the valuation estate; suite section 39b
had dodged it with a past date (2026-09-01, TYRE-91). `dispatch_tyre`'s
`least(p_sent_on::timestamptz, now())` put a same-day dispatch behind its
removal (TYRE-93). An e2e step built a future date as `new Date()` plus one
UTC day, which `app.tenant_today` (UTC+2) already reads between 22:00 and
24:00 UTC (TYRE-92). `make db-test` failed warm because a clamp to `now()`
tied two events that `app.tyre_in_estate_asof` orders by `occurred_at,
recorded_at` (TYRE-121).

**The rule:**

- An event instant is `least(derived_date::timestamptz, now())`, never a
  bare date cast, and a user-supplied date that drives one is bounded
  against `app.tenant_today()` (2026-09-01). Where the caller supplies a
  date rather than a timestamp, the instant is `now()` when the date equals
  the tenant's today, otherwise `least(date::timestamptz, now())` cast in
  the tenant's zone. `app.tenant_day_instant` (000037) computes that
  instant: `now()` for the tenant's today, tenant-local midnight for an
  earlier day, and NULL for a future day so the caller refuses. A movement
  that takes a day is placed by `app.place_movement` (000067, U253), the
  one rule for it: an earlier day lands at that midnight, or one
  microsecond after a movement of the tyre, or of the position it fills,
  already recorded that day, and a day before the last movement is
  refused. Never a tie, and never a clamp onto the same instant: two events
  at one instant make `tyre_in_estate_asof` ambiguous (2026-09-03).
- Comparing `occurred_at::date` reads the session `TimeZone`, which nothing
  in this deployment pins: use the `< ((d + 1)::timestamp AT TIME ZONE 'UTC')`
  boundary `000016` uses, so two predicates in one `WHERE` cannot disagree
  by a day. And when a test avoids a shape rather than asserting on it, ask
  what it is avoiding (2026-09-01).
- A test that needs a date the tenant will call future uses a fixed
  far-future literal, never arithmetic on the browser or CI clock. Any
  `new Date()` in a spec that reaches a tenant-day comparison is a finding
  (2026-09-03).
- Before treating a suite section 39p failure as a regression, read the
  clock (`SELECT now()` in the container). Between 22:00 and 24:00 UTC the
  section proves nothing either way; re-run after the UTC day rolls over.
  The fix is a tie-break the two events cannot share and belongs to the
  merged 000031 (TYRE-121), never to the suite. `app.tyre_in_estate_asof`
  (000016) still orders by `occurred_at DESC, recorded_at DESC`, so the tie
  stands (2026-09-03).

## 2026-09-03 — A banner-delimited slice of `make db-test` output is not a stable baseline (TYRE-93)

**What happened:** the standard way of proving a slice left the pinned
sections alone — `make db-test 2>&1 | sed -n '/== 7\./,/== 9\./p'`, diffed
before and after — reported a PASS line as *missing* when nothing had
changed. `\echo` banners go to stdout and psql's `NOTICE` lines to stderr, so
`2>&1` interleaves two streams whose relative order is not fixed: the last
`NOTICE` of section 18 printed one line after the `== 19.` banner on the
second run and fell outside the range. Chasing it as a real regression costs
a reset cycle; believing it costs more.

**The rule:** diff the ordered `NOTICE`/`PASS` stream, never a
banner-delimited range. `diff <(grep PASS before.log) <(grep PASS after.log)`
with the new section's own lines filtered out is order-stable and covers the
whole suite; slice it with `sed -n '/<first pinned PASS text>/,/<last>/p'` on
that stream if a section-scoped diff is wanted.

## 2026-09-03 — An idempotency guard makes a "does nothing after X" assertion vacuous (TYRE-94)

**What happened:** `app.generate_inspection_tasks` skips any unit that
already holds an OPEN or ESCALATED task, so "park the unit, generate again,
no new task appears" passed even with the `v.status = 'ACTIVE'` filter
deleted — the second call creates nothing for any unit, parked or not, so the
assertion could not have caught the regression it was meant to guard.

**The rule:** before asserting that a filter excluded something, clear
whatever the guard keys on (here: cancel the existing tasks, and move the
as-of date past the due-date window) and pair the claim with a control the
same call still acts on. If the assertion cannot fail when the rule under
test is removed, it is testing the guard, not the rule.

## 2026-09-01 — Renaming a CSS class is unchecked by every gate we have (TYRE-91)

**What happened:** a review commit renamed `.tyre-dispose`
to `.tyres-row-form` in `TyreList.tsx` and not the eight rules in
`fleet.css`, and both register row forms lost their styling. `make check`
and `make e2e` passed: nothing in this codebase connects a `className` to a
stylesheet, and e2e asserts on roles and text by design (web/CLAUDE.md). A
screenshot found it. An orphaned-selector gate was tried and dropped,
since `capture.css` composes class names (`cap-pos--${band}`).

**The rule:** a CSS class rename is a two-file edit — grep the old name across
`web/src` and confirm zero hits before committing. When a change touches a
stylesheet or a `className` at all, screenshot the affected screens before and
after; four of five screens being byte-identical is what makes the fifth one's
difference worth reading. Do not trust a green gate for anything visual.

## 2026-09-01 — A function parameter's `numeric(p,s)` is discarded; only a local rounds (TYRE-91)

**What happened:** `app.set_tyre_cost` and `app.receive_tyres` stored
different `rand_per_mm` for the same input. `receive_tyres` put the
price in a `numeric(12,2)` local, which rounds to cents; `set_tyre_cost`
divided its `p_price` argument, and Postgres discards a parameter's type
modifier. The stored rate could not be reproduced from the price beside
it: a cent off at Appendix E magnitude.

**The rule:** never rely on a parameter's declared precision — it is
documentation, not behaviour. Round money explicitly, into a typmod'd local
or with `round(x, 2)`, before any arithmetic whose result is stored. And
when two writers must agree to the cent, pin the invariant with a value that
can actually break it: the existing check used a 2dp price, which no
rounding-order bug can fail.

## 2026-09-01 — `display_code_counter` has no `ON DELETE CASCADE` on `tenant_id`, unlike every other tenant FK (TYRE-91)

**What happened:** a Task 8 test fixture (`plantGeneratedPolicyTenant`)
seeded a row in `app.display_code_counter` for a GENERATED-policy tenant,
then let `plantTenant`'s existing `t.Cleanup` delete the tenant as usual.
Cleanup failed on `display_code_counter_tenant_id_fkey` (23503). Every other
tenant-scoped table in the schema declares `tenant_id ... REFERENCES
app.tenant(id) ON DELETE CASCADE` (migration 000001 onward); migration
000030's `display_code_counter` is the one exception, plain `REFERENCES
app.tenant(id)` with no cascade.

**The rule:** any test (or future write path) that plants a row in
`app.display_code_counter` must delete it explicitly before the owning
tenant is deleted — register the counter's own `t.Cleanup` after the
tenant's, since `t.Cleanup` runs LIFO. Do not assume a tenant delete cascades
through every tenant-scoped table in this schema; `display_code_counter` is
the one it does not.

## 2026-09-01 — Two refusal branches sharing a SQLSTATE make a cross-tenant probe vacuous (TYRE-91)

**What happened:** suite section 39l probed isolation by calling
`app.dispose_tyre` on another tenant's tyre and expecting `TY012`, but
the fixture tyre was `FITTED`, which `dispose_tyre` also refuses with
`TY012`. Run with RLS bypassed, the probe still printed PASS. The fix
matched the RLS branch's message (`'no such tyre in this fleet'`) and
added a second probe through `set_tyre_cost`, which refuses from another
function with another SQLSTATE.

**The rule:** a cross-tenant refusal probe must target an operation whose
*observable outcome* genuinely differs between "RLS correctly hid the row"
and "RLS leaked the row but something else also refused it" — asserting only
a shared SQLSTATE is not enough, because two different code paths can raise
the same SQLSTATE for entirely different reasons. Before trusting such a
probe, check whether the fixture row would independently fail the same
check for a non-RLS reason, and if there is any doubt, add a second probe
through a different function so no single error code (or message string) is
carrying the whole proof. Extends the 2026-08-20 "a test that cannot fail is
worse than no test" entry and the 2026-08-28 WITH-CHECK-mask entry: same
family — a security-relevant assertion that passes for the wrong reason.

## 2026-09-01 - What a plan or a handover states is a hypothesis until checked against the code (2026-08-26; TYRE-4, TYRE-91)

**What happened:** on TYRE-4 (2026-08-26) a plan's summary blocks disagreed
with its own code three times; three values handed over as settled were
wrong (a test count, a predicted mutation result), caught only because
the implementer re-ran the derivation; and a test titled "type the full
`1200`" typed `120`, which self-review and a diff skim passed. On TYRE-91
(2026-09-01) B5's Task 13 brief narrated an e2e flow (a TY011 message
among its steps) that no landed task had built and one task's DoD forbade.

**The rule:**

- Where a plan describes an interface in prose and also shows the code, the
  code wins: check the two against each other before dispatching, and treat
  a prose/code disagreement as a defect in the prose, not a choice. Never
  build a file list from a summary block alone (2026-08-26).
- Before writing a spec against a flow a plan narrates, check each step
  against the specific task brief that was meant to build that step's UI
  surface, and against the component source, not against the plan's
  description of the flow. A plan's prose is written once, ahead of
  implementation, and nothing re-verifies it against what landed
  (2026-09-01).
- Hand over the derivation, not just the result, and say which values are
  expected rather than observed: an implementer can only check reasoning it
  can see. Count with a command, never by eye. When a prediction and an
  observation disagree, work out why before assuming the observation is the
  error; the mismatch above exposed that two guards were each load-bearing
  for a different failure, which the original reasoning had missed
  (2026-08-26).
- Hand over the literal input and the complete list of assertions, never
  the intent alone: an intent restated in a comment is indistinguishable
  from an intent implemented. When reviewing a test, read its inputs against
  its name; never let its comment stand in for either (2026-08-26).

## 2026-09-01 — A ban proven against the forms that were written is unproven against the forms that are reachable (TYRE-95)

**What happened:** B4.5's rule 6 lint gate banned the `toLocale*` methods and
proved each selector with a planted violation. Every plant was a form already
in the tree, and three routes to the same browser-zone formatting sailed
past: `Intl.DateTimeFormat(...)` called without `new` (ECMA-402 permits it),
`const { DateTimeFormat } = Intl`, and aliasing `Intl` itself. TYRE-95 closed
them with two further selectors, each proven by its own plant.

**The rule:** when banning behaviour with an AST selector, enumerate the
syntactic routes the platform offers to that behaviour — call-without-`new`,
destructuring, aliasing, bracket access — and plant one violation per route,
not per selector written. Extends the 2026-08-20 "prove the test can fail"
entry: these plants did fail, but only against the shapes someone had
happened to type, which proves the selector, not the ban.

## 2026-09-01 — A migration that renames a schema object orphans every Go string naming it (TYRE-95)

**What happened:** migration 000027 folded email uniqueness to
`(tenant_id, lower(email))`, replacing the unique index the reactivate race
translates through. `conflictCodes` kept the old index name as its key, so
the new index's `23505` would no longer map to the intended refusal, and a
full green `make check` said nothing — no test drove the race into the
renamed index. Review caught it; the fix re-keyed the map and added
`TestConflictCodesNameLiveSchemaObjects`, which resolves every key against
the live schema.

**The rule:** when a migration renames, replaces or drops a named schema
object, `rg` the Go tree for the old name as a string literal before calling
the migration done — error translation couples to names the compiler never
checks. Any new map keyed on schema object names needs a test that resolves
its keys against the live schema, as `conflictCodes` now has.

## 2026-08-31 — A grep cannot answer "have I updated every construction of this type"

**What happened:** TYRE-89 made `timezone` a required field on `Me`. The plan
named three fixtures to patch; an implementer searched the tree and reported
"exactly three, no fourth"; a reviewer then searched independently and
confirmed it. All three were wrong. A fourth lived at `routes.test.tsx:12` as
`const actor = (capabilities: string[]): Me => ({ … })` — an arrow factory,
which shares no searchable shape with an annotated object literal, and which
a fixture could dodge entirely by carrying no annotation at all. `tsc` found
it in seconds and the branch had been left not typechecking.

**The rule:** when a change makes a field required on a shared type, find the
call sites with the typechecker, never with a search — `make lint` runs
`tsc`, so run it before believing the sweep is done. Never accept "I grepped
and found them all" as evidence that every construction was updated, from a
subagent or from a reviewer.

## 2026-08-31 — `make web-test` passing says nothing about eslint

**What happened:** two idioms that read as ordinary vitest cost a fix round
each in B4.5, both invisible to the test run. `String(init?.body)` fails
`@typescript-eslint/no-base-to-string`, because `RequestInit.body` is
`BodyInit` and `String()` on a `Blob` or `FormData` yields `"[object Object]"`
— which would also have made the assertion pass while testing nothing.
`new Promise(() => {})`, the usual "request that never settles", fails
`@typescript-eslint/no-empty-function`.

**The rule:** run `make lint` after changing any web test file, not just
`make web-test` — the type-aware rules live only there and test files are not
exempt. To assert on a stubbed `fetch` body, narrow it with a `typeof` guard
that throws, never a cast: the cast silences the linter and keeps the vacuous
assertion. To hold a request in flight, use a deferred whose executor assigns
the resolver, and release it before the test ends.

## 2026-08-28 — A WITH CHECK kill can be masked by an unrelated FK (TYRE-81)

**What happened:** Task 3's cross-tenant insert probe on `app.vehicle` left
`created_by` to its `app.current_actor_id()` default (000017, DR-013). With
RLS disabled to prove the test could fail, the insert still errored,
as `23503` on `vehicle_created_by_fkey`'s composite FK `(tenant_id,
created_by)`, not `42501` from the policy, so RLS was never reached.

**The rule:** every audit-columned table (000017 stamped `created_by` plus its
tenant-scoped composite FK onto roughly thirty tables) needs a WITH CHECK proof
that stamps `created_by` explicitly with a real user from the *target* tenant,
not left to its default. A row that would fail on an unrelated FK regardless
of the policy under test proves nothing when the kill succeeds for the wrong
reason. Before trusting a RED, confirm which constraint produced it.

## 2026-08-28 — `package httpapi`'s own `require` function shadows testify's import (TYRE-77)

**What happened:** the B3 plan's Task 2 test code imports
`"github.com/stretchr/testify/require"` unaliased into a new white-box test
file declaring `package httpapi`. `refusal.go:322` already defines a
package-level function `require(a auth.Actor, c auth.Capability) error` (the
capability-check helper `api/CLAUDE.md` documents). Go merges identifiers
across every file sharing one package name, so the build fails:
`require already declared through import of package require`. The plan was
written and tested against a description of the file, not the file itself.

**The rule:** any new `package httpapi` (not `httpapi_test`) file that needs
testify's `require` must alias the import — `req "github.com/stretchr/testify/require"`
— exactly as `ratelimit_test.go` already does, with the same explanatory
comment. This is a permanent property of the package, not a one-off typo:
every future white-box test file in `internal/httpapi` hits it. Check for an
existing same-name package-level identifier before trusting a plan's
unaliased import block for an internal test file.

## 2026-08-27 — A requirement declared unbuildable was never re-read (TYRE-4, CS-4)

**What happened:** the capture slice shipped the odometer field empty and
raised "FR-INS-020 cannot be built as written" to the sponsor, on the strength
of a quotation — *"optional, pre-filled… It shall never block a tyre
inspection"* — carried between documents rather than fetched. The live
requirement pre-fills a **projection** for the driver to **confirm or
correct** and records confirmed values only, which already contains the guard
the objection asked the errata to invent. The escalation, the assumption
recorded in the questions file, the PR's Decisions paragraph and a week of the
sponsor's attention were all spent on a requirement that says something else.

**The rule:** before declaring a requirement contradictory, unbuildable or in
conflict with another, fetch its current text from Confluence and quote it in
full. An ellipsis in a quotation is where the answer usually was. This costs
one MCP call; not doing it costs a sponsor round trip and a build of the wrong
thing.

## 2026-08-27 — A window with one bound answers a different question (TYRE-66)

**What happened:** FR-INS-038's duplicate guard bounded its interval below
only. Every test asked whether a later capture was refused, so the whole suite
agreed with a predicate that would silently discard any capture arriving out
of order — which, behind a durable outbox, is the ordinary case rather than
the exotic one.

**The rule:** when a rule is about the distance between two events, test it in
both directions. A test suite that only ever plants the older event first
cannot see a missing bound, and "within N hours of each other" is symmetric
whatever order the payloads happen to arrive in.

## 2026-08-26 — A mutation check is only as wide as the run you check it with (TYRE-4)

**What happened:** an implementer reported a mutation as "4 failed across
3 files"; against the whole suite it failed 5 across 4. Later a session
killed by a rate limit mid-check left `DRAFT_KEY = "current-v2"` live in
the working tree, in the branch's most load-bearing file, and its report
said nothing of the edit.

**The rule:** run a mutation against the **whole suite**, never a file subset and
never `-t`. The count is the evidence, and a count from a filtered run is
evidence about the filter. Revert it immediately — never hold one across a
long-running command — and prove the tree is clean with `git status
--porcelain`. Whoever dispatched the agent checks the tree too, and checks it
hardest when the agent died: a killed process reverts nothing, and the diff it
leaves reads exactly like intended work.

## 2026-08-26 — Position ids repeat across units of the same axle configuration (TYRE-4)

**What happened:** the capture client keyed its draft, diagram lookup,
done set and review index on `position_id` alone, but `app.position`
belongs to an axle configuration, so a superlink's two links share every
id. One trailer's readings overwrote the other's, and the submit carried
20 readings of 29 while the header read "29 of 29 done". Every multi-unit
fixture gave each unit distinct ids.

**The rule:** never key client state on a position id alone. The identity of a
reading is the pair `(position_id, vehicle_id)`, which is what `app.reading`'s
`UNIQUE (inspection_id, position_id, vehicle_id)` has said since 000001. Build
every multi-unit fixture from two units of the *same* configuration so they
share ids — that is the ordinary superlink, and a fixture with per-unit distinct
ids is blind to this whole class of bug.

## 2026-08-26 - Fake timers deadlock IndexedDB, skip testing-library's drain and fire outside act() (TYRE-4)

**What happened:** on TYRE-4 an unrestricted `vi.useFakeTimers()`
deadlocked every IndexedDB operation, because Dexie and `fake-indexeddb`
complete requests on a real `setTimeout`, and the leaked timers failed
six tests. The first `userEvent` after faking timers hung, because
`@testing-library/react`'s `asyncWrapper` advances a fake clock only when
it sees a `jest` global, which vitest lacks. A timer advanced outside
`act()` left `aria-current` stale, so a helper took a branch no driver
takes.

**The rule:**

- When faking timers around code that touches IndexedDB, restrict `toFake`
  to exactly what you need (`["setInterval", "clearInterval", "Date"]`),
  and do the IndexedDB setup under real timers before switching.
- Wait for the condition rather than for a fixed number of ticks before
  asserting on fire-and-forget async work: `vi.waitFor(...)`, not one
  `await new Promise((r) => setTimeout(r, 0))`. A single real tick is
  enough on an idle machine and not under a loaded full-suite run, where
  the same sequence needs several: a fixed sleep there is a flaky test that
  teaches people to re-run the suite, which is how a real regression gets
  waved through. (This rule once prescribed the single tick, and that
  advice produced exactly such a flake in the outbox heartbeat test.)
- Always put `vi.useRealTimers()` in a shared `afterEach`, not only at the
  end of the test that enabled them: a test that times out never reaches
  its own cleanup, and leaked timer state misattributes the failure to
  whatever runs next.
- A Vitest project combining `vi.useFakeTimers()` with
  `@testing-library/react` needs a `jest` shim in shared test setup,
  satisfying the detection gate without claiming to be jest.
  `web/src/test/setup.ts` already carries one: do not remove it, and do not
  diagnose a fake-timer hang by reaching for `toFake` first.
- Wrap every `vi.advanceTimersByTime`/`advanceTimersByTimeAsync` that can
  fire a React state update in `await act(async () => { ... })`. A bare
  advance is only safe when nothing it fires touches component state.

## 2026-08-26 — A finished subagent cannot be resumed unless you wrote its id down (TYRE-4)

**What happened:** a task review came back with changes requested, and the
process prescribes resuming the same implementer for the early fix rounds so
it keeps its context. The agent id was not in the ledger, and a completed
in-process subagent does not appear in `ListAgents` — that lists peer sessions,
not finished children. Several turns went into hunting temp transcript files by
modification time and guessing from an empty output file, then the round was
dispatched to a fresh agent anyway, which had to re-derive context the original
already had.

**The rule:** record a dispatched subagent's agent id in the ledger on the same
line as the commit it produced, at dispatch time, not when you next need it.
The id is unrecoverable once the agent finishes and your own context has moved
on, and every recovery route from there is a guess.

## 2026-08-26 — An expected value can be correct and still prove nothing (TYRE-4)

**What happened:** a boundary expectation was derived by hand, verified to be
the value the code really produces, and handed to an implementer — and the
assertion built from it still could not fail. Asserting `pressureKpa === null`
for a guarded pressure field held whether or not the guard existed, because
removing the guard wrote its bad value into a *different* field.

**The rule:** correctness and discriminating power are two different
properties, and checking the first does not give you the second. For every
assertion, name the mutation it is supposed to catch and confirm that mutation
would flip it. Extends the 2026-08-20 entry below beyond security tests: prove
the test can fail, not just that it currently passes.

## 2026-08-21 - A control nothing enforces is decoration (2026-08-20; TYRE-21)

**What happened:**

- 2026-08-20 (TYRE-21): `web/.npmrc` set `min-release-age=14`, but the npm
  bundled with Node 22 predates the key and ignores unknown config without
  a warning, and `npm config get` echoes the value back even on an npm that
  ignores it. The supply-chain gate read as configured while enforcing
  nothing.
- 2026-08-21: an earlier comment-style document changed nothing: generated
  comments kept violating it because it was never in context when comments
  were written, and nothing checked the output.

**The rule:**

- Never verify a control by checking its configuration is present; verify
  the enforcing tool's version supports it, or better, test the artefact
  the control is supposed to protect. Presence proves the file was read,
  not that anything is enforced (2026-08-20). The release-age case is now
  refused by `make lint`'s `npm-release-age-check` and by ci.yml's
  "Release-age gate is active" step, which both require npm 11.10.0 or
  later, and `scripts/check-release-age.mjs` checks the lockfile in CI.
- A convention only holds if it is either in the writer's context at write
  time (CLAUDE.md) or enforced on the artefact afterwards (hook, lint, CI),
  ideally both. A standalone standards document with neither is decoration.
  See `docs/comments.md` for the pattern applied (2026-08-21).

## 2026-08-20 — A test that cannot fail is worse than no test

**What happened:** the RLS isolation suite passes vacuously when run as a
superuser — every assertion becomes a no-op that still prints PASS. Nothing
looked wrong until the suite was made to assert its own runtime identity
(check 0).

**The rule:** for any test guarding a security property, first prove the
test *can* fail — run it in the broken configuration, or make it assert the
preconditions that give it teeth.
