# Lessons

Traps that no check catches yet. Each entry names one, and what to do until a
gate, hook, type or test can catch it. A rule that a check already holds, or
that belongs beside the code it is about, does not live here.

One shape per entry, newest first:

```
## YYYY-MM-DD - The trap, in a few words (TYRE-123)

What to do, in one to three lines. What happened, in a clause, only if the
rule needs it.
```

An entry says what was seen, on which version. It never makes a failed test
all right. When something fails in a way that would fool the next session,
fix the cause or add a check in the same branch, and write an entry only if
neither is possible.

When a check comes to hold an entry, delete the entry in the same commit. Find
what cites it first: `rg --hidden -n --glob '!.git/**' -e '2026-08-31' -e '31 Aug'`
for each date in its heading, and its title words. Point each citing line at
where the rule now lives, or drop the citation. Leave citations in migrations
already on `develop`, specs, reviews and `docs/delivery-history.md`: they are
records.

## 2026-11-29 - A cloud session has no Docker daemon (2026-10-20; TYRE-445, TYRE-321)

Never start `dockerd` there. Run gates through `make`: `make check` takes its
cloud path by itself, while a bare `go test` skips every database test and
prints `ok`.

## 2026-11-14 - A routine keeps its own connector list (TYRE-481)

When a connector is renamed or re-added, update each routine's stored
connectors as well (its page, or RemoteTrigger `get`, `mcp_connections`). When
a close-out cannot reach Jira, check that list first.

## 2026-11-14 - A credential's rights are probed where they apply (TYRE-473)

Probe a cloud session's rights from inside a cloud session, never from this
host. Probe a merge right only on a pull request already merged: on an open
one, a credential that may merge does.

## 2026-11-11 - Shell and tool traps on this host (2026-11-10, 2026-11-03, 2026-10-19, 2026-09-30, 2026-09-06, 2026-09-05)

- Never put `-r` in an `rg` flag cluster: it means replace, and the printed
  line is rewritten. Quote a line from `sed -n`, never from search output.
- Git Bash splits `PATH` at a drive's colon, so a `C:/` folder is never
  searched and the real binary runs. Add a stub's folder as `/c/...`, and
  check that `command -v` prints the stub before the first call.
- `jq -r` writes CRLF, and grep without `-U` never matches a CR. Strip CRs
  before comparing lines, test with more than one line, and look for a CR
  with `grep -U`.
- Write long files, or text that holds a heredoc, with the Write tool. Never
  splice SQL with `String.replace`: `$$` in the replacement becomes `$`.
- A hand-typed `docker run -v` or `docker compose run` needs a Windows path
  (`$(pwd -W)`) and `MSYS_NO_PATHCONV=1`; the Makefile carries both. Python
  names UTF-8 when it reads or writes, and decodes subprocess output from
  bytes.

## 2026-11-10 - TaskStop on a background `make api-run` leaves its container running (TYRE-471)

After `TaskStop`, run `docker ps` and `docker stop <name>` the `golang`
container on :8080. Never kill the process listening on :8080: it is Docker
Desktop.

## 2026-11-05 - `scrollWidth <= clientWidth` misses a value spilling past its box (#167)

To prove a value fits, type the widest value it can hold and compare its
`getBoundingClientRect()` with the box's, inset by the border.

## 2026-11-03 - A text parser patched one finding at a time opens a new hole each round (#151, #162)

Ask the tool that owns the format where one can answer (git, a ruleset). For a
hand-written parser, add every probe a review raised to its test first, see
each red, then make one structural change.

## 2026-10-31 - A config taken whole at a rebase stop drops the base's rules, and lint stays green (#154)

At a rebase stop on a config or allowlist, keep `develop`'s file, add the
branch's changes, and check that `git diff origin/develop -- <file>` removes
only what was meant. Prove an import ban with a planted import from every
folder depth.

## 2026-10-26 - Importing a lazy route's stylesheet first does not load it first (TYRE-443)

Vite appends a shared lazy sheet after the importer's own, and visit order
changes it again. Never let a rule win by coming later: make the rule that
must win more specific. There is no `@layer` yet.

## 2026-10-02 - A refetch is read only after the render that proves it (2026-09-03; TYRE-92, TYRE-317)

After a refetch, wait with `findBy` for something worked out from the new
result: query-core notifies observers on `setTimeout(0)`.

## 2026-10-02 - Agents in one checkout share its index and its database (2026-08-26, 2026-09-03, 2026-09-09, 2026-09-23)

- Before each commit, check the branch and that the staged files are exactly
  the task's. Cut a worktree with `git worktree add` from `origin/develop`.
- Give each parallel agent its own scratch folder, and gate on its report's
  last line, never on the file existing.
- A worktree's gate loads its branch's schema into the shared `tyre-pg`: run
  it with `COMPOSE_PROJECT_NAME=tyreplatform`, and reset before the next
  checkout uses the database.

## 2026-10-01 - Down files restore state, not text (2026-08-26, 2026-09-05, 2026-09-15; TYRE-252, TYRE-317)

A down file restores the state its up found: the first definition plus every
later `ALTER`. Read that from the migrated database, never from one migration
file. Prove it by catalogue (`migrate down 1`, read the property the up set,
`up 1`), never by a suite run, and check the `NN/d name` line names the
migration under test.

## 2026-09-29 - `npm ci` beside a running dev server leaves `node_modules` short (2026-09-23; TYRE-143, TYRE-180)

Stop the dev server and see port 5173 closed before `npm ci`. When typed lint
fails on a file you did not touch, check that its import resolves before
reading the diff.

## 2026-09-29 - A database measurement counts only alone, straight after a reset (2026-09-16, 2026-09-17; TYRE-247, TYRE-257, TYRE-348)

Nothing else touches the database during `make db-volume` or `make
db-explain`. Load only as `make db-reset` then `make db-volume`, and name the
cause of a slow load from `pg_stat_statements` before blaming the change.

## 2026-09-25 - A run on a database something else wrote to proves nothing (2026-08-27, 2026-09-01; TYRE-85, TYRE-97, TYRE-269)

A bare `make db-test` or a focused `go test` uses the database as it finds
it: `make db-reset` first. A suite section stages its rows inside `BEGIN` and
`ROLLBACK`, never behind an existence guard.

## 2026-09-24 - A gate the pipe hook does not name is still a gate (2026-08-26, 2026-09-16; TYRE-4, TYRE-252)

The hook knows `make`, `npm`, `npx`, `go` and `gh`. A script of the repo's own
(`bash scripts/x.test.sh`, `node scripts/...`) is a gate too: redirect it to a
file and read its own exit code, or set `pipefail` first.

## 2026-09-19 - A control read on the admin connection sees a tenant-scoped function as empty (TYRE-36)

A control on the admin connection binds `app.tenant_id` itself, in a
transaction it rolls back, and asserts it is not empty before comparing.

## 2026-09-08 - A refusal test can pass on the wrong refusal (2026-08-28; TYRE-75, TYRE-81)

- To test a policy's write half, set it to `WITH CHECK (true)`: leaving it
  out reuses `USING`. On an audited table, match the message naming the table
  under test, since the audit log refuses with the same 42501.
- A cross-tenant insert sets `created_by` to a real user of the target
  tenant, or the composite foreign key refuses it first.

## 2026-09-07 - A mutation proof needs the whole suite, and a sweep can stop it first (2026-08-26; TYRE-158, TYRE-4)

Run a deliberate break against the whole suite, never a subset; undo it at
once and check `git status --porcelain`. A grant restored to prove a later
section fails trips the catalogue sweep first: run that section alone, from
its `\echo` to its `ROLLBACK;`, as `app_login`.

## 2026-09-05 - A control character in source passes every gate (TYRE-101)

A text file that `git diff --stat` shows as `Bin` holds one. Find it with
`grep -nP '[\x00-\x08\x0b\x0c\x0e-\x1f]' <file>`.

## 2026-09-03 - A stale API fails e2e specs the branch never touched (TYRE-72, TYRE-92)

Restart the API before every `make e2e`: the reseed re-creates schema `app`,
and a warm pool's prepared statements fail with `XX000` or `0A000`. CI's
browser job is the result that counts.

## 2026-09-03 - A calendar date is not an instant (2026-09-01; TYRE-91, TYRE-92, TYRE-93, TYRE-121)

Place a dated event through `app.tenant_day_instant` or `app.place_movement`,
never a bare date cast. A test date the tenant must call future is a fixed
far-future literal, never arithmetic on the browser or CI clock. Until
TYRE-121 adds a tie-break, check 39p proves nothing between 22:00 and 24:00
UTC.

## 2026-09-01 - `app.display_code_counter` does not cascade a tenant delete (TYRE-91)

Delete a planted counter row before its tenant: register its `t.Cleanup`
after the tenant's.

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
never a fixed tick. Keep the `jest` shim in `web/src/test/setup.ts`.
