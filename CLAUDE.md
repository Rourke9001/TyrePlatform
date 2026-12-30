# CLAUDE.md

Tyre Track manages tyres for truck fleets, as one multi-tenant service for logistics
operators. Drivers capture tread and pressure per tyre on a phone. Managers see the
condition, value and cost per kilometre of every tyre.

Jira holds the work. Confluence holds what the product must do: the SRS, scope and
project brief. Read a requirement there by searching for its ID, never from a copy on
disk. If you cannot reach it, say which IDs you did not read. Agreed changes sit in the
errata table at the top of SRS Part 3, and the latest row that names an ID wins.

## Rules that hold everywhere

Breaking one is a bug even when every test passes.

1. **Tenant isolation lives in the database.** Row-level security on every table,
   `security_invoker` on every view, and an app role that is never a superuser.
   Never application code alone.
2. **Money is exact.** `numeric` in SQL, a string in Go, JSON and TypeScript. No
   float, no arithmetic on money outside SQL.
3. **Readings and fitment events never change.** A correction is a new event.
   Never add a route that edits one.
4. **A tread reading is an ordered set of measurements across the tyre.** The database derives
   the lowest, which governs. A view of one reading shows them all with the lowest marked: only
   a list or a tile may show the lowest alone. Positions are outer, centre and inner, seen from
   the vehicle's centre line.
5. **Every threshold, band and rate is the tenant's setting.** Never a constant.
   If you are about to type `4.0`, read it from configuration. If the tenant has not set
   one, say so. Never fall back to a number. A physical or transport limit is a named constant
   that matches the database's.
6. **A moment is stored in UTC. A day is the tenant's day.** Use
   `app.tenant_today`, never a UTC date, and show times in the tenant's timezone.
7. **Online first, with a durable outbox on the phone.** An inspection and its
   photographs are held until the server has them. No sync engine, no background
   sync.

The platform reports the tenant's own thresholds. It never says a vehicle is
roadworthy or legal. The sample readings in the seeds are test data, never findings
about real vehicles.

## Building well

- **Agents copy what they find, so leave only what is worth copying.** If the
  pattern beside you is a workaround, fix it or use a better one. Do not repeat it.
- **Fix the cause.** Look for the other places with the same fault in the code you
  touch, and fix them together. If a fix needs more fixes to stand up, take it out
  and find another way.
- **Delete before you add.**
- **Try the hard cases of a large ticket in the running app before you plan it.** Plan at most eight
  tasks, or cut the ticket up. Build a shared part with one page, and have it reviewed there before
  another page uses it.
- **After a first review with five or more serious faults, patch nothing** until `/design-audit` has
  judged the design. `docs/how-work-runs.md` has the detail.
- **Make a mistake impossible before you warn about it**: design first, then a
  type or constraint, then lint, then a test. Written rules come last. To add a line
  to a `CLAUDE.md`, take one out.
- **Write no comment by default.** If you need to explain or excuse code, change the
  code. `docs/comments.md` has the few exceptions. New comments carry no IDs; a test
  that proves a requirement starts its name with the ID.
- **Check a claim before you build on it**, in the code, the running system or the tool's docs.
- Plain words and straight quotes, in code, docs and anything a user reads.

## Where things go

- A rule about tyres goes in SQL, with a test in `db/tests/`. Never work out a valuation figure
  in Go or in a handler's SQL string: select it.
- HTTP, sign-in and moving bytes go in Go, and so does what a person's role allows (ADR-0013).
  The phone warns from its own copy of the thresholds. Nothing else repeats a rule about tyres.
- `api/`, `db/` and `web/` each have a `CLAUDE.md`, and `.claude/rules/` holds rules
  for smaller parts. They load by themselves.
- `docs/architecture.md` says how the parts fit, and `docs/adr/` says why. Write an
  ADR for a choice that later work must live with: tenancy, sign-in, hosting, how
  data moves, a new dependency. Edit it when the decision changes.
- Product documents stay in Confluence, never here.

## Commands

`make help` lists them all.

```
make db-up          # Postgres in Docker, port 5433
make db-reset       # a fresh database with the seeds
make lint           # every format and lint check
make check-changed  # lint, and the tests of what you changed
make check          # everything CI runs, except the browser tests
```

Run `make check-changed` before each commit. CI on the pushed commit is the full gate. Read a gate's own exit code and never pipe it: a hook refuses the pipe.

The suite pins two sets of figures: the fifteen Appendix E valuations to the cent,
and the Appendix J exceptions (19, of them 11 urgent, with 9 positions below the
threshold). If one of those moves, your change is wrong. Never skip, loosen or retry a
test, or give it more time, to get it green. Change one only when the behaviour changed on
purpose or you have shown the test is wrong, in the same commit, and say so in the pull
request. Never loosen a test about isolation, money or immutable rows.

## Working

- `docs/how-work-runs.md` says which steps a ticket needs, how a review runs, and the
  few times to stop for the owner. Read it before you start a ticket or a review.
- Cut a branch from `develop`, named `TYRE-123-short-description`. Commits look like
  `feat(capture): TYRE-42 add auto-advance`. Work reaches `develop` only through a pull
  request, and the owner merges it. Never push to `main`.
- Ask the owner when the answer changes what a user sees, a figure, which data is kept or who may
  see it, or what the product promises. Settle everything else yourself and say what you chose.
- A ruling or document that stands in the way of good work is there to be changed.
  Change an engineering one in your pull request and say so. Ask before you change a
  product one. Never change a rule or a check to close a finding against your own work, or
  to turn a red check green. If a check is wrong, fix it in its own commit, with a case it
  must still refuse, and name it first under Decisions.
- Search `docs/lessons.md` when something fails in a way you did not expect.
- Post nothing outside this repo, Jira and Confluence without the owner's word.

## Not in scope

The first release is SRS Appendix H, as the errata table in SRS Part 3 amends it. Anything else
waits, whatever its priority: a tyre marketplace, tracking devices and pressure sensors, native
apps, reading tread from photographs, and purchasing or accounting links.
