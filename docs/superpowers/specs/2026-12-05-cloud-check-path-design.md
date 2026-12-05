# `make check` runs in a cloud session without Docker

Date: 2026-12-05. Ticket: TYRE-497 (epic TYRE-10), with its comments 14423
and 14426. Status: awaiting the owner's approval. The ticket cites no SRS
requirement. This is build tooling and instruction files, no product code.

The owner answered the two product questions on 5 Dec 2026 at 19:35Z. The
answers are verbatim in the run's state file and summarised under
Decisions.

This spec departs from the ticket in two places:

1. The ticket's example is `make check CLOUD=1`. Here `make check` takes
   its cloud path by itself in a cloud session, and `CLOUD=1` still works
   (section 1).
2. Making `/pipeline` launch in a cloud session is not part of this work.
   The reading found it cannot, for reasons the gates do not touch, and
   the owner sent that to TYRE-499 (Not in this work).

## Intent

The owner is away from the PC from 25 to 31 Dec 2026 and wants work to go
on in cloud sessions (U256, TYRE-321 comment 14422). A cloud session has
no Docker daemon, and `make check` stops at its first Docker call. So a
session there can run some suites by hand, with two hand steps and one
trap that prints `ok` for tests that never ran (`docs/lessons.md`,
2026-11-29), and it has no single command that says "the gates are green".

After this work a cloud session types `make check`, as a local one does.
It runs every gate that needs no Docker and no browser download, says
which gates it left to CI, and exits non-zero when anything fails. The
pull request's CI is then the full gate.

## What the reading showed

- **Docker enters `make check` at six places.** `db-up` (`Makefile:88-92`),
  the `MIGRATE`, `PSQL_SUPER` and `PSQL_APP` defaults (`Makefile:58-66`),
  `db-provision-test` (`Makefile:172-176`), `GO_RUN` and `GO_DOCKER` behind
  `api-test`, `fmt` and three lines of `lint` (`Makefile:237-252`, `476`,
  `492-494`), `api-release-check` (`Makefile:266-268`) and `infra-lint`
  (`Makefile:289-304`). `web-production` needs no Docker but downloads
  Chromium (`Makefile:317-319`).
- **The environment already replaces three of them.** The "TyrePlatform"
  cloud environment sets `PSQL_SUPER`, `PSQL_APP`, `MIGRATE` and the three
  `TEST_*` URLs, and the Makefile's `?=` lets them win. With them
  `make -o db-up db-reset`, `make db-test`, `make db-test-privileged`,
  `go test` from `api/`, `npm test` and `make web-bundle` passed in a
  fresh container on 29 Nov (TYRE-497 comment 14426).
- **CI already runs most of the rest natively.** Its `api` job runs gofmt,
  vet, staticcheck and the tests with no container
  (`.github/workflows/ci.yml:218-222`), and its `database` job runs
  `scripts/provision-tenant.test.sh` against a native `psql`
  (`ci.yml:106-113`). The Makefile's Docker wrappers exist because the PC
  is Windows with no host Go or psql, not because the commands need them.
- **Go's tests pass falsely without their URLs.** Each integration test
  skips when `TEST_DATABASE_URL` is unset, and `go test` still prints
  `ok` (`api/internal/store/store_test.go:28-31`).
- **A cloud session is marked.** Claude Code sets `CLAUDE_CODE_REMOTE=true`
  there (code.claude.com/docs/en/env-vars), and
  `.claude/hooks/gh-token-required.sh:7-10` already reads it. Every cloud
  close-out since 14 Nov has passed that hook with no token.
- **CI does not run on a session branch.** It runs on a pull request and
  on a push to `develop` or `main` (`ci.yml:3-6`), so a cloud session gets
  the full gate only once its PR is open.
- **Nothing on the PC can run the cloud path for real.** The PC has no
  host Postgres, Go or psql, and CI's jobs are not built like the cloud
  container. The first real run is in a cloud session on the PR's branch.
- **`/pipeline` cannot launch in a cloud session whatever the gates do.**
  `scripts/pipeline.sh:37` starts a new terminal `claude`, the run's
  settings live in that launcher, and Hand-over's `gh pr` calls use
  GraphQL, which the cloud's proxy refuses
  (`.claude/commands/close-out.md:13`). This is TYRE-499.

## Goals

1. In a cloud session, `make check` runs every gate of the local
   `make check` that needs no Docker daemon and no browser download, on
   the container's own tools.
2. It names each gate it skips, with the reason and the CI job that runs
   it, and exits non-zero on any failure.
3. `db-reset` and the other `db-up` dependants work there without
   `-o db-up`, and a stopped Postgres is started.
4. The instruction files say what a cloud run uses in place of the local
   `make check`, and that the PR's CI is the full gate.
5. The two cloud entries in `docs/lessons.md` say what is true after this
   work, and so does each line that cites them.

## Non-goals

- Launching `/pipeline` in a cloud session, its `gh pr` calls and its
  guard check there (TYRE-499).
- `make guard-check`. It keeps its explicit `CLOUD=1` and does not read
  `CLAUDE_CODE_REMOTE` (TYRE-481 set that, and TYRE-499 owns the
  pipeline's call).
- `make api-run`, `make e2e`, `make db-shell` and `make db-down`. None is
  part of `make check`, and each still needs Docker.
- Any change to the cloud environment's setup script, which lives in
  claude.ai and not in this repository.
- Any change to what CI runs, other than running this work's own test.

## Anti-goals

- A local `make check` that changes. With `CLOUD` unset and
  `CLAUDE_CODE_REMOTE` not `true`, `make -n check` prints the same lines
  before and after this work, plus the one line that runs this work's
  own test.
- A skip that says nothing. A gate left out in a cloud session prints a
  line, every time.
- A second copy of a gate. Where a cloud recipe and a local one run the
  same check, they call the same script or the same command, and only
  the wrapper differs.
- A pass that did not run. Cloud mode refuses to start the Go tests
  without their three URLs.

## Constraints

- Every line of a gate must be able to fail it (`Makefile:480-482`,
  TYRE-49).
- `make lint` keeps CI's set and order (`CLAUDE.md`, Code style). A skip
  holds its place in that order.
- The Go toolchain is pinned in four places that
  `scripts/check-go-pins.mjs` holds to one minor (TYRE-379). A native Go
  of another minor formats and vets differently.
- Comments follow `docs/comments.md`: one constraint per comment, with
  its ID.
- `docs/how-work-runs.md`, `CLAUDE.md` and the files under `.claude/` are
  not docs-only, so this PR gets the full code review.

## Approaches

**How cloud mode is chosen.** Three ways were weighed.

- *An explicit flag only*, `make check CLOUD=1`, as the ticket's example
  and `make guard-check CLOUD=1` have it. Every call site then has to
  carry the flag: the implementer's prompt, the lead's two gate-log
  targets, the fixer brief's `make fmt`, `/ticket` step 12. Each is a
  place to forget it, and a forgotten flag in a cloud session is a gate
  that dies at its first Docker call.
- *The session's own marker only*, `CLAUDE_CODE_REMOTE=true`. No call
  site changes. But the ticket's own example would silently do nothing.
- *Both*, chosen. Cloud mode is on when `CLOUD` is `1` or
  `CLAUDE_CODE_REMOTE` is `true`. A cloud session types what a local one
  types, and the flag is there for a direct call.

**Who starts Postgres.** The ticket allows a SessionStart hook or the
target. The target, chosen, works for every caller, a subagent included,
and runs only when a database target runs. A hook would also fire in
every local session and would need its own guard.

**The gates that need tools the environment lacks.** Bicep, actionlint
and the production-bundle browser test could run if the owner added the
tools to the environment's setup script and allowed Playwright's download
host. The owner chose to skip them and let CI run them (product question
2). It costs the owner nothing and adds no pin to keep in step.

**Proving it.** A CI job that built the cloud container's tools and ran
the cloud path would prove it on every PR. Rejected: the setup script
that defines the container is not in the repository, so the job would be
a second copy that drifts from the real one, and only a cloud session
proves the real one. This work tests the Makefile's choices with dry
runs and the Postgres start with stubs, and the ticket's definition of
done item 5 is the real run.

## The design

### 1. The switch

One Makefile variable holds the mode. It is on when `CLOUD` is `1`, from
the command line or the environment, or when `CLAUDE_CODE_REMOTE` is
exactly `true`. Any other value of either, the empty string included,
is local mode, as the `gh` hook's cases T7 to T9 read the same variable
(`scripts/hooks.test.sh:124-126`).

Both switches reach the gate that `make pipeline-lint-log` and
`make pipeline-test-log` start. The script between them clears
`MAKEFLAGS` (`scripts/pipeline-gate-log.sh:18`), but make puts a
command-line variable in a recipe's environment, and
`CLAUDE_CODE_REMOTE` is in the environment already. Section 8 tests it,
so nothing here passes the flag on by hand.

`guard-check` keeps reading `CLOUD` alone.

The first line any of `make fmt`, `make lint`, `make test` or
`make check` prints in cloud mode says so, and says which of the two
switches turned it on.

### 2. What cloud mode needs before it runs

Before its first gate, a cloud-mode `fmt`, `lint` or `test` checks what
it is about to rely on, and fails with one line per problem:

- Before `test` only: `PSQL_SUPER`, `PSQL_APP`, `MIGRATE`,
  `TEST_DATABASE_URL`, `TEST_ADMIN_DATABASE_URL` and
  `TEST_JOB_DATABASE_URL` are each set to something that does not start
  `docker`. The message names the variable and says to start the session
  on the "TyrePlatform" environment. `fmt` and `lint` need none of the
  six.
- _Amended 5 Dec 2026, after approval (lead's call 12): the check reads
  the toolchain Go selects for `api/`, not the installed one, and gofmt
  is that toolchain's own. The bullet below is the approved text._
- Before all three: the installed Go's minor is the one `api/go.mod`'s
  `go` line names. The message prints both. `fmt` is included because it
  rewrites `api/` with the host's gofmt before `lint` runs.

`py-tools-check` and `npm-release-age-check` already cover ruff and npm,
and stay as they are. No check looks for `psql`, `migrate` or
`pg_isready` on `PATH`: a missing one fails its own gate by name.

### 3. Postgres

In cloud mode `db-up` does not call Docker. It asks `pg_isready` whether
a server answers on `PG_PORT`. If one does, it prints the line `db-up`
prints today and returns. If none does, it runs
`pg_ctlcluster 16 main start`, which the 29 Nov proof used, and waits for
`pg_isready`, 30 seconds at most. It exits non-zero, naming the
environment, when `pg_ctlcluster` is not installed, when the start fails,
or when the server does not answer in time.

Every `db-up` dependant then works as written: `db-reset`, `db-migrate`,
`db-volume`, `db-provision-test`, `provision-catalogue` and
`record-consent`.

### 4. The gates in cloud mode

Each row is a gate of the local `make check`, in its order.

| Gate | In cloud mode |
| --- | --- |
| `hooks-install` | unchanged |
| `fmt`: gofmt | `gofmt -w .` in `api/`, on the host's Go |
| `fmt`: prettier, ruff | unchanged |
| `lint`: `py-tools-check`, `npm-release-age-check` | unchanged |
| `lint`: gofmt check, `go vet`, staticcheck | the same three commands in `api/`, on the host's Go |
| `lint`: `api-release-check` | skipped and named |
| `lint`: `infra-lint`, Bicep lint and build-params | skipped and named |
| `lint`: `infra-lint`, actionlint | skipped and named |
| `lint`: `infra-lint`, the two workflow checks and their self-tests | unchanged |
| `lint`: web format, eslint, stylelint, typecheck, ruff, comment style, Go pins, money paths, job log contract, `web-bundle` | unchanged |
| `test`: `db-reset`, `db-test`, `db-test-privileged` | unchanged recipes, on the environment's commands, after section 3's `db-up` |
| `test`: `db-provision-test` | `scripts/provision-tenant.test.sh` with `PSQL="psql -h localhost -p $(PG_PORT) -U postgres"`, `MIGRATE="migrate -path=db/migrations"` and `PG_HOSTPORT=localhost:$(PG_PORT)` _Amended by lead's call 13: the migrate is the command word of the environment's `MIGRATE`, not a `migrate` on `PATH`._ |
| `test`: `api-test` | `go test -count=1 -tags devheader ./...` in `api/`, with the three `TEST_*` URLs the environment set |
| `test`: `web-test` | unchanged |
| `test`: `web-production` | skipped and named |
| `test`: the twelve script tests, and this work's own | unchanged |

Three notes on the table.

- `-count=1` is there because the local run starts a fresh container
  each time and so never reads a cached result. A host run would.
- The release check is skipped, not rebuilt natively. U103 defines it as
  a check on the binary the image ships, run inside `api/Dockerfile`'s
  build stage (`Makefile:263-265`). A native version would copy that
  stage's two `go build` lines into the Makefile, a second copy that can
  drift from the image, or move them into a script the Dockerfile calls,
  which changes the build that deploys. CI's `api` job builds the stage
  on every PR (`ci.yml:226`).
- The provisioning test cannot take the environment's `PSQL_SUPER` and
  `MIGRATE`, because its contract is a `psql` that names no database and
  a `migrate` with no `-database`
  (`scripts/provision-tenant.test.sh:12-14`). So the Makefile names the
  two commands for this one target, the way CI's `database` job names
  its `psql` (`ci.yml:109`). The test builds its own URLs with the
  password `postgres` (`scripts/provision-tenant.test.sh:109`), and the
  environment trusts local connections, so the password is not checked
  there. That the test passes over `localhost` on the environment is an
  assumption until the cloud run of definition of done item 5.

### 5. A skip

A skipped gate prints one line at its place in the run, and that line is
all it does:

```
SKIPPED in a cloud session: <gate>: <reason>. CI runs it: <job>, <step>.
```

The four are:

| Gate | Reason | CI job and step |
| --- | --- | --- |
| `api-release-check` | the check is the image's own build stage | Go, Release binary names no dev header |
| Bicep lint and build-params | the Bicep CLI runs from a Docker image | Infrastructure and workflows, Bicep and workflow lint |
| actionlint | actionlint runs from a Docker image | Infrastructure and workflows, Bicep and workflow lint |
| `web-production` | the cloud's network does not allow Playwright's Chromium download | Browser smoke, Production bundle under its CSP |

There is no closing summary. The lead's gate runs `make lint` and
`make test` apart and never `make check`, and a red gate stops before
any summary could print. The fixed prefix is what a reader searches a
log for: `rg -n '^SKIPPED in a cloud session' <log>`.

A skip exits 0. Nothing else in cloud mode may exit 0 without running
its check.

### 6. The instruction files

Each edit is a few sentences. None restates the table above. They point
at the Makefile.

- **`docs/how-work-runs.md`, stage 4.** In a cloud session `make check`
  runs the gates that need no Docker and names the ones it leaves to CI.
  The PR's CI is then the full gate, and the work is not ready for the
  merge until CI is green on the pushed head.
- **`docs/how-work-runs.md`, The review loop,** the paragraph on a red
  gate. In a cloud session the lead's own gate is the cloud set, so CI on
  the pushed head is the first run of the skipped gates. A red there is
  handled as that paragraph already says.
- **`.claude/commands/pipeline.md`.** One short section, "The gates in a
  cloud session", cited from Implementation, from the Review loop's gate
  paragraph and from Hand-over step 4. It says the same two things, that
  the PR body's "How it ran" lists the skip lines when the gate ran in
  cloud mode, and that launching a run in a cloud session is TYRE-499.
  It changes no step, no brief and no command.
- **`.claude/commands/ticket.md`, step 12.** In a cloud session the PR's
  CI is the full gate, so the session waits for it green before it tells
  the owner the PR is ready for review.
- **`CLAUDE.md`, Commands.** One sentence after the block, and the
  `make check` line of Repo etiquette keeps its meaning.
- **`docs/implementation-order.md:250-261`.** The paragraph says
  `make check` does not run in the cloud until row 46 merges, and cites
  both lessons entries. It is rewritten to what holds after the merge.
- **`make help`.** The `check`, `lint`, `test`, `fmt` and `db-up` lines
  each mention the cloud path in a clause.

### 7. `docs/lessons.md`

Both entries are updated, not deleted, because each still names a
failure that can recur.

- **2026-10-20 (TYRE-445).** No Docker daemon runs in a cloud session and
  starting one is refused. That stays. Its rule changes from "run the
  gates the container can run natively" to "run `make check`, which
  takes its cloud path". The half about plugins is untouched.
- **2026-11-29 (TYRE-321).** The two traps stay, since a bare `go test`
  or a cluster on another environment can still meet them. Its rule
  loses the hand steps (`pg_ctlcluster` first, `-o db-up`, counting
  `--- SKIP`) and the sentence that ends "until TYRE-497 lands". The new
  rule is to run the gates through `make` in a cloud session, never the
  bare commands.

The register's header gives the search for citing lines. On 5 Dec it
found one, `docs/implementation-order.md:256-257`. The builder runs it
again on the branch, for both dates in both forms and for each title's
words, and updates every hit in the same commit as the entry.

### 8. Tests

One new script test joins `make test` and CI's `infra` job, in the shape
of the script tests already there. It proves, with no Postgres, no Go
and no Docker:

1. With neither switch, a dry run of `make check` still names Docker for
   `db-up`, the Go steps, the release check and `infra-lint`.
2. With `CLOUD=1`, and separately with `CLAUDE_CODE_REMOTE=true`, a dry
   run of `make check` runs no `docker` command.
3. `CLAUDE_CODE_REMOTE` set to `false`, `1` or the empty string is local
   mode.
4. Each of the four skip lines appears in a cloud dry run: three under
   `make lint` and one under `make test`.
5. The Postgres start, against stub `pg_isready` and `pg_ctlcluster`:
   up means no start, down means one start and a wait, a missing
   `pg_ctlcluster` and a server that never answers each exit non-zero
   with the environment named.
6. Section 2's checks: each unset variable, a variable that starts
   `docker`, and a wrong Go minor each exit non-zero and name the cause.
   The Go check runs before `fmt` as well.
7. An explicit `CLOUD=1` on `make pipeline-lint-log` and on
   `make pipeline-test-log` reaches the gate each starts, and so does
   `CLAUDE_CODE_REMOTE=true`.

The PR also records, once, that `make -n check` in local mode prints the
same on the branch as on its merge base, apart from the new test's line.

## How we will know it worked

The ticket's definition of done, item by item.

1. Sections 1, 4 and 5, shown by the test of section 8 and by item 5's
   cloud run.
2. Section 3, the same.
3. Section 6.
4. Section 7.
5. Two runs. `make check` is green on the PC, which the implementer and
   the lead's gate show. And `make check` is green in a cloud session on
   the "TyrePlatform" environment, on the PR's branch, with its output on
   the PR. Only the owner can start that session (TYRE-497 comment
   14423), so it is one step the owner owes after the PR opens and
   before the merge. The hand-over message gives the prompt to paste. A
   red run there is fixed in that session on the branch, as on the manual
   path.

## Decisions

Owner, 5 Dec 2026, 19:35Z:

- **Product question 1, the cloud launch.** "Own linked ticket". TYRE-497
  stays at its definition of done, and TYRE-499 is raised and linked for
  launching `/pipeline` in a cloud session, to merge before 25 Dec.
- **Product question 2, the three gates.** "Skip, CI runs them". The
  release check is a fourth skip the question did not name. It is the
  lead's call 7, for the owner to check at approval.

## Lead's calls

Engineering questions the lead settled, each with its source.

1. **Cloud mode is on for `CLOUD=1` or `CLAUDE_CODE_REMOTE=true`.**
   Source: `.claude/hooks/gh-token-required.sh:7-10` reads the same
   marker; code.claude.com/docs/en/env-vars documents it. Both reach a
   gate the gate-log script starts, since make exports a command-line
   variable to its recipes
   (https://www.gnu.org/software/make/manual/html_node/Variables_002fRecursion.html).
2. **`guard-check` does not read the marker.** Source:
   `docs/runbooks/github-access.md:156-157` records that a local session
   can set the marker itself, and rows 4 to 6 are the local controls.
3. **The target starts Postgres, not a SessionStart hook.** Source:
   TYRE-497's definition of done item 2 allows either;
   code.claude.com/docs/en/cloud-environments says the environment's
   snapshot keeps the disk and loses anything that was only running, so
   something has to start it in every session.
4. **Cloud mode requires the environment's six variables and defines no
   defaults for them.** Source: `docs/lessons.md`, 2026-11-29, the false
   `ok`. A default nobody runs is untested code. The provisioning test's
   three inputs are not among the six, and the Makefile names them
   (section 4), as `ci.yml:109` does. Amended by call 13.
5. **Native Go is refused on another minor.** Source:
   `scripts/check-go-pins.mjs:2-6` (TYRE-379). Amended by call 12.
6. **`go test` takes `-count=1` in cloud mode.** Source: TYRE-497 comment
   14426 ran it that way; https://pkg.go.dev/cmd/go#hdr-Testing_flags
   says a cached result is reused unless `-count=1` is given.
7. **The release check is skipped in cloud mode, a fourth skip.** Source:
   `Makefile:263-265` and `api/Dockerfile:16-20`. The gate is the image's
   build stage, so it cannot run without Docker, and the two native
   versions each break a rule of this spec (section 4, first note). The
   builder check raised it.
8. **Both lessons entries are updated, not deleted.** Source:
   `CLAUDE.md`, Working with me: an entry is deleted only when its
   failure cannot recur.
9. **No CI job mirrors the cloud container.** Source: Approaches,
   Proving it.
10. **No closing summary of the skips.** Source: `Makefile:405-411`, the
    lead's gate runs `lint` and `test` apart; the builder check raised it.
11. **The Go minor check also runs before `fmt`.** Source: Constraints,
    the Go pin; the builder check raised it.
12. **The Go that cloud mode checks and runs is the toolchain Go selects
    for `api/go.mod`, not the installed one** (added 5 Dec 2026, after
    approval). The owner's probe of the "TyrePlatform" environment that
    day printed an installed `go1.24.7` against the pin's 1.27, so call 5
    as first written refused every cloud run. Cloud mode now does three
    things:
    - It compares the minor of `go env GOVERSION`, run in `api/`, with
      the `go` line's. Go's own switch supplies the pinned toolchain when
      the installed one is older, and a host that cannot switch still
      reports its installed version and is refused.
    - It runs gofmt as `$(go env GOROOT)/bin/gofmt`, read in `api/`,
      because the `gofmt` on `PATH` stays the installed one after a
      switch.
    - It leaves `GOTOOLCHAIN` as the host has it.

    Source: https://go.dev/doc/toolchain ("the `go` command uses its own
    bundled toolchain when that toolchain is at least as new as the `go`
    or `toolchain` lines", and switches when the line is newer). Two
    runs on the PC on 5 Dec 2026 showed the rest. `golang:1.24.7-alpine`
    with `GOTOOLCHAIN=auto` in `api/` printed `go1.27.0` and a `GOROOT`
    under `golang.org/toolchain@v0.0.1-go1.27.0.linux-amd64` holding `go`
    and `gofmt`, while `command -v gofmt` stayed `/usr/local/go/bin/gofmt`.
    With `GOTOOLCHAIN=local` the same image printed `go1.24.7` and
    `go vet` stopped with "go.mod requires go >= 1.27".
13. **The provisioning test's migrate is the environment's own binary,
    not a `migrate` on `PATH`** (added 5 Dec 2026, after approval and
    after the PR opened; amends call 4 and the `db-provision-test` row
    of section 4). The first cloud run of `make test` on the
    "TyrePlatform" environment, that day, passed every gate but this
    one: `scripts/provision-tenant.test.sh:109` stopped with "migrate:
    command not found". The environment sets `MIGRATE` to
    `/root/go/bin/migrate -path=db/migrations -database <the tyre URL>`,
    and `/root/go/bin` is not on `PATH`. Cloud mode now gives the test
    the command word of the environment's `MIGRATE` with
    `-path=db/migrations` and no `-database`. The test's psql and its
    host and port stay as section 4 names them, which the same run
    showed working over `localhost`. Source: the owner's cloud run and
    its `MIGRATE` value, both recorded on TYRE-497.

## Left to the builder

- Whether the Postgres start and section 2's checks are scripts or
  recipe lines, and their names. The stub cases of section 8 have to be
  able to run them.
- How the Makefile branches between the two modes, so long as the local
  dry run does not change.
- The exact wording of each message, within section 5's fixed skip line.
- The new test's name and where its cases sit.
- The wording of each instruction-file edit, within section 6.
- Whether to try the native recipes in a Linux container on the PC
  before the cloud run. It is allowed and not required.

## Not in this work

- **Launching `/pipeline` in a cloud session.** TYRE-499, linked to
  TYRE-497. It needs trial sessions in the cloud and cannot be proven
  from the PC. `/ticket` step 12 opens its PR with `gh pr create` too,
  which the cloud refuses, and TYRE-499 carries that as a comment.
- **Running Bicep, actionlint or the production-bundle test in the
  cloud.** The owner's answer to product question 2. If it is wanted
  later, it starts with the environment's setup script.
