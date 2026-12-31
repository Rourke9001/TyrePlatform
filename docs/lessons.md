# Lessons

Traps that no check catches yet, newest first: `## YYYY-MM-DD - The trap (TYRE-123)`, then
what to do in one to three lines. When something fails in a way that would fool the next
session, fix the cause or add a check. Write an entry only if neither is possible. An entry
never makes a failed test all right.

A rule that belongs beside the code it is about goes there. When a check comes to hold an entry,
or its cause is gone, delete the entry in the same commit, and point what cites its date or its
title (`rg --hidden`) at where the rule now lives.

## 2026-12-29 - A container that starts can hang a browser test (TYRE-531)

It gives this PC a new network address, and Chromium then fails its waiting requests with
`net::ERR_NETWORK_CHANGED`. Read the failed requests in the trace before you believe a hang.

## 2026-12-28 - Reading `.claude/settings.local.json` prints the GitHub token (TYRE-518)

`cat` or the Read tool on it puts `GH_TOKEN` in the session's transcript, and `env` does the
same. To see what is set, run `jq '.env |= map_values("set")' .claude/settings.local.json`. To test
the token, run `make guard-check`. If the token was printed, tell the owner, who replaces it.

## 2026-12-25 - The migrate tool goes back without undoing anything (TYRE-555)

With no down file, `migrate goto` to a lower number (v4.20.1) exits 0 and
records it, and the schema stays as it was. Never run `down` or a lower `goto`.

## 2026-12-10 - A database suite that hangs on some runs can be a plan chosen on half-refreshed statistics (TYRE-503)

The sign is a backend on CPU that waits on no lock. Do not re-run the job or raise its
limit. Keep the database that hung, and reproduce it on copies of it with
`autovacuum_naptime` at 1 to 5 seconds. Never `ANALYZE` between two tries.

## 2026-11-14 - A credential's rights are probed where they apply (TYRE-473)

Probe a cloud session's rights from inside a cloud session, never from this
host. Probe a merge right only on a pull request already merged: on an open
one, a credential that may merge does.

## 2026-11-11 - Shell and tool traps on this host

- Never put `-r` in an `rg` flag cluster: it means replace, and the printed
  line is rewritten.
- Git Bash splits `PATH` at a drive's colon, so a `C:/` folder is never
  searched and the real binary runs. Add a stub's folder as `/c/...`, and
  call `require_stubs_on_path` (`scripts/test-helpers.sh`) before the first case.
- `jq -r` writes CRLF, and grep without `-U` never matches a CR. Strip CRs
  before comparing lines, and test with more than one line.
- Write long files, or text that holds a heredoc, with the Write tool. Never
  splice SQL with `String.replace`: `$$` in the replacement becomes `$`.
- A hand-typed `docker run -v` or `docker compose run` needs a Windows path
  (`$(pwd -W)`) and `MSYS_NO_PATHCONV=1`; the Makefile carries both.

## 2026-11-10 - TaskStop on a background `make api-run` leaves its container running (TYRE-471)

After `TaskStop`, run `docker ps` and `docker stop <name>` the `golang`
container on :8080. Never kill the process listening on :8080: it is Docker
Desktop.

## 2026-11-05 - `scrollWidth <= clientWidth` misses a value spilling past its box (#167)

To prove a value fits, type the widest value it can hold and compare its
`getBoundingClientRect()` with the box's, inset by the border.

## 2026-11-03 - A text parser patched one finding at a time opens a new hole each round (#151, #162)

Add every probe a review raised to the parser's test first, see each red,
then make one structural change.

## 2026-10-31 - A config taken whole at a conflict drops the other side's rules, and lint stays green (#154)

Keep `develop`'s file, add the branch's changes, and check that
`git diff origin/develop -- <file>` removes only what was meant.

## 2026-10-26 - Importing a lazy route's stylesheet first does not load it first (TYRE-443)

Vite appends a shared lazy sheet after the importer's own, and visit order
changes it again. Never let a rule win by coming later: make the rule that
must win more specific. There is no `@layer` yet.

## 2026-10-02 - A refetch is read only after the render that proves it (TYRE-92, TYRE-317)

After a refetch, wait with `findBy` for something worked out from the new
result: query-core notifies observers on `setTimeout(0)`.

## 2026-10-02 - Agents in one checkout share its index

- Before each commit, check the branch and that the staged files are exactly
  the task's.
- Give each parallel agent its own scratch folder, and gate on its report's
  last line, never on the file existing.
- Run a worktree's gates with `COMPOSE_PROJECT_NAME=tyreplatform` and a
  `PG_DB` of its own, from `make db-reset` on, and end with `make db-drop`.

## 2026-09-29 - `npm ci` beside a running dev server leaves `node_modules` short (TYRE-143, TYRE-180)

Stop the dev server and see port 5173 closed before `npm ci`. When typed lint
fails on a file you did not touch, check that its import resolves before
reading the diff.

## 2026-09-25 - A run on a database something else wrote to proves nothing (TYRE-85, TYRE-97, TYRE-269)

A bare `make db-test` or a focused `go test` uses the database as it finds
it: `make db-reset` first. A suite section stages its rows inside `BEGIN` and
`ROLLBACK`, never behind an existence guard.

## 2026-09-24 - A gate the pipe hook does not name is still a gate (TYRE-4, TYRE-252)

The hook knows `make`, `npm`, `npx`, `go` and `gh`. A script of the repo's own
(`bash scripts/x.test.sh`, `node scripts/...`) is a gate too: redirect it to a
file and read its own exit code.

## 2026-09-19 - A control read on the admin connection sees a tenant-scoped function as empty (TYRE-36)

A control on the admin connection binds `app.tenant_id` itself, in a
transaction it rolls back, and asserts it is not empty before comparing.

## 2026-09-08 - A refusal test can pass on the wrong refusal (TYRE-75, TYRE-81)

- To test a policy's write half, set it to `WITH CHECK (true)`: leaving it
  out reuses `USING`. On an audited table, match the message naming the table
  under test, since the audit log refuses with the same 42501.
- A cross-tenant insert sets `created_by` to a real user of the target
  tenant, or the composite foreign key refuses it first.

## 2026-09-07 - A deliberate break can be stopped before the test it is for (TYRE-158, TYRE-4)

Break the code, run the one named test, see it fail for the reason you named,
undo it and check `git status --porcelain`. Run the whole suite only to claim
that nothing covers a line. A grant restored to prove a later section fails
trips the catalogue sweep first: run that section alone, from its `\echo` to
its `ROLLBACK;`, as `app_login`.

## 2026-09-03 - A test date that depends on the clock (TYRE-91, TYRE-92, TYRE-93, TYRE-121)

A test date the tenant must call future is a fixed far-future literal, never
arithmetic on the browser or CI clock.

## 2026-08-27 - A requirement declared unbuildable was never re-read (TYRE-4)

Before you call a requirement contradictory or unbuildable, fetch its current
text and quote it in full. The ellipsis is where the answer was.

## 2026-08-26 - Position ids repeat across units of one axle configuration (TYRE-4)

Never key capture state on a position id alone: use `cellKey`, the vehicle
and the position. Build multi-unit fixtures from two units of the same
configuration.

## 2026-08-26 - Fake timers deadlock IndexedDB (TYRE-4)

Fake only what the test needs (`toFake: ["setInterval", "clearInterval",
"Date"]`), after IndexedDB is set up under real timers. Advance inside `await
act(...)`, restore real timers in `afterEach`, and wait with `vi.waitFor`,
never a fixed tick.
