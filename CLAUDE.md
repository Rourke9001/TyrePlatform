# CLAUDE.md

Fleet tyre management platform. Multi-tenant SaaS sold to logistics operators.
Drivers capture tread and pressure per tyre position on a phone; fleet managers
get a live dashboard of condition, value and cost-per-kilometre.

**Jira is the current state of the work; Confluence is the authority.** The
SRS, POC scope and agreement, project brief, axle configuration reference and
capture sheet analysis live in Confluence, and the account's Atlassian connector
reads both. Read a ticket from Jira and the requirements it cites from Confluence,
never from a local copy: anything under `docs/spec/` is untracked and may be
stale. Read the project brief before substantive design work. Search the SRS;
do not read it end to end.

A requirement that does not fit, or a better approach than the SRS
describes, stops the work and is put to the owner. On a yes, the change is
recorded as a comment on the ticket being worked, and the SRS row is
prepared for the owner's Cowork agent. No new ticket is raised, and the SRS
is updated, never worked around (U194, owner, 9 Nov 2026).

## The capture target

> A driver captures a vehicle in about three minutes, on a phone, in the sun,
> with gloves on.

This is the UX target capture is designed to, not a rule, an acceptance
criterion or a KPI (owner, 29 Sep 2026); web/CLAUDE.md carries the SRS figures.
A completed sheet carries **three tread readings per position**, so a superlink
is 108 numeric entries, not 52, and a change that adds taps or seconds per
position needs a reason that outweighs them. Adoption is the whole game.

## Non-negotiable rules

Carry these without being reminded. Violating one is a bug even if tests pass.

1. **Tenant isolation lives in the database.** Row-level security, never
   application code alone. Two traps, both covered by tests: the app must not
   connect as a superuser (`FORCE ROW LEVEL SECURITY` does not bind one), and
   every view needs `security_invoker = true` or it runs as its owner and
   returns every tenant's rows.
2. **All money is `DECIMAL`/`numeric`.** Never float. Never `float64`. The
   acceptance gate is cent-exact reproduction of a 2021 valuation.
3. **Readings and fitment events are immutable.** Enforced by revoking
   `UPDATE`/`DELETE` from the app role, not by convention. Do not add an
   endpoint that edits one; add a compensating event.
4. **Tread is never a scalar.** It is an ordered set of width-wise readings
   with a materialised `MIN()` as the governing value (CR-011).
5. **Every threshold, band and rate is tenant configuration.** Never a
   hard-coded constant. If you are about to type `4.0` for the removal
   threshold, stop.
6. **Timestamps stored UTC**, displayed in tenant timezone.
7. **Online-first, with a durable submit outbox** (ADR-0009). Reads are
   fetched live; what is protected on-device is the in-progress inspection,
   held durably until the server acknowledges it, and its photographs, each
   held until the API acknowledges it (ADR-0026). Do not build an offline
   sync engine, and do not depend on background sync.
8. **`rand_per_mm` lives on the individual tyre**, not on the pattern or size.
   The same pattern appears at R205.71/mm and R284.38/mm in real data.

## Commands

Every command is in the Makefile, and `make help` lists them.

```
make db-up          # Postgres 16 in docker, port 5433
make db-reset       # drop, apply schema, regenerate and load seeds
make db-test        # the verification suite, as a non-superuser
make test           # the product's tests: db, api, web
make lint           # every static gate, the same set as CI in the same order
make check          # hooks-install + fmt + lint + test + tools-test. Run before every commit.
make check-changed  # lint, then the tests of each folder this branch touches
make tools-test     # the tests of our own scripts, hooks and workflows
make pipeline T=TYRE-123  # one job (a ticket, or T="TYRE-1 TYRE-2" for a small-fix bundle) to a reviewed PR
```

`make db-test` is the important one. It asserts tenant isolation, append-only
grants, `security_invoker` on every view, all 15 Appendix E valuations to the
cent, and the Appendix J exception set. **If it fails, nothing else matters.**
`make db-test-privileged` is not the suite; `db/CLAUDE.md` says what it proves.
In a cloud session `make check` runs every gate that needs no Docker, and the
PR's CI is the full gate (TYRE-497).

## Architecture

See `docs/architecture.md` and the ADRs in `docs/adr/`. **Where logic belongs:**
if it is a business rule about tyres, it goes in SQL and gets a test in
`db/tests/`. If it is about HTTP, auth, or moving bytes, it goes in Go. Never
reimplement a valuation rule in Go: the acceptance gate rests on there being one.

## Code style

`api/CLAUDE.md`, `db/CLAUDE.md` and `web/CLAUDE.md` each load when you work in
that folder. A rule for one part of a folder is in `.claude/rules/` and loads
with the files it names. Keep each of these files under 200 lines: detail goes
to a rules file or to `docs/`, with a line left behind that points at it.

**UI design skills advise; ADR-0015 and ADR-0020 decide.** No Tailwind, shadcn,
GSAP, component library or CDN font, whatever a skill recommends. Read
`web/CLAUDE.md`, The design system, first.

**Formatting and linting are not advisory.** Every command in `make lint`
can fail the build. If a gate cannot run, fix the gate; do not let it pass
silently. Three hooks refuse a call outright: a gate piped into anything (`set -o
pipefail` is the way through), an edit to a migration already on
`origin/develop` (write a new pair), and a local `gh` command without the
restricted token. Without `jq` on `PATH` the first two let the call through.
`docs/runbooks/github-access.md` has these, and what holds a merge and a push.

**Comments.** `docs/comments.md` is the full standard. Comment *why*, never
*what*, and never narrate a change or compare to the old code. **One constraint
per comment, in a few lines, with its requirement ID** (`FR-VAL-006`, `CR-011`),
so the code and the spec stay findable from each other. One rationale lives in
one place; other files cite it. Measurements, rejected alternatives and
cross-file storytelling go to `docs/lessons.md`, the ADR or the spec. `TODO`
needs a ticket ID on the same line. Comments and user-facing strings follow
`/unslop`: no em dashes, straight quotes, plain words. Run `/comment-audit` when
closing out a branch. `db/migrations/000001_init.up.sql` shows the house style.

## Testing

- Business rules are tested in SQL, against the golden fixture, not mocked.
- The Appendix J fixture produces exactly **19 exceptions, 11 urgent, 9 running
  positions below the removal threshold**, computed by one view,
  `app.v_exception`. "Three tiers agree" means each checks the same pinned
  expectation independently (`docs/architecture.md`, The Appendix J agreement).
  Capture never reads the view and never will: it warns from its own
  implementation of the same thresholds (`web/src/capture/warnings.ts`).
- Do not weaken a test to make it pass. If a test is wrong, say so and explain
  why before changing it.

## How work runs

Every ticket runs five stages in order: spec, plan, red team, implement,
code review. `make pipeline T=TYRE-nnn` runs them with an agent team, and
`/ticket` is the manual path. `docs/how-work-runs.md` is the authority for
the stages, small fixes, which bugs a branch fixes, severity, the review
loop and the owner's stops. Read it before you work a ticket, review a
branch, fix a finding or class a bug. Hold these without opening it:

- A bug the branch introduced, or one on its path, is fixed on the branch.
- Nothing that wrote the code reviews it.
- A verified finding against rules 1 to 3 stops for the owner (U304).
- The owner merges, always.

## Repo etiquette

- `develop` is the integration branch and what staging runs; `main` is what
  production runs, and it only advances by fast-forwarding to a vetted `develop`
  commit (ADR-0004, ADR-0017). Do not commit to `main` directly. `develop` takes
  a change only through a pull request (ruleset 21929055, U201).
- Branch: `TYRE-123-short-description`, cut from `develop`. Rebase, do not merge,
  onto `develop`.
- Commits: conventional commits with the key, such as `feat(capture): TYRE-42 add
  thumb keypad auto-advance`.
- Run `make check` when you finish a task and before committing, not just the
  test you were working on.

## What this project is NOT

- **Not an audit of anyone's fleet.** The sample readings and photographed
  sheets are specification input and test data. Never present them as findings
  about real vehicles.
- **Not the full SRS.** We build the POC subset in SRS Appendix H. The SRS
  marks ~250 requirements Must; Appendix H is the real list.
- **Not a compliance system.** The platform reports the tenant's *configured
  policy* thresholds. It does not determine roadworthiness or legal minimums
  and must never be described as doing so.
- **Not a marketplace.** The tyre-seller marketplace is post-POC (ADR-0003).
  It implies a second customer type, which is a tenancy decision, not a
  feature. Do not build toward it without an explicit decision.
- Out of scope: telematics/TPMS, native apps (PWA only), ML tread reading from
  photos, procurement and accounting integration.

Sponsor, commercial, IP and legal questions are handled outside the project, and
Jira carries codebase and infrastructure work only (owner, 29 Sep 2026). One
answer shapes the schema throughout: tread positions are outer/centre/inner
relative to the vehicle centreline (CHG-010), and pre-convention captures carry
`orientation_known = false`.

## Working with me

- **`docs/lessons.md` is the register of things that did not work.** Check it
  before retrying anything that may have been tried before: an entry means **do
  not try it again**; do what its rule says. You may edit it without asking. When
  an approach, tool or command fails in a way that would fool the next session
  too, append an entry in the same session, never for a typo or a transient
  error. When you can show an entry's cause is gone, delete it with the evidence
  in the commit message, and fix each line that cites it, as the register's
  header says (TYRE-484, U215).
- **Do not force code to work.** If a fix causes more problems than the one it
  solves, or only stands up with workarounds propped against it, delete it and
  say so rather than patching around it (owner, 6 Sep 2026).
- Prefer `rg` over `grep`, `fd` over `find`. Create no README or unneeded file.
- Before an architectural decision, write an ADR (`/adr` scaffolds one).
- If a requirement in the SRS conflicts with the project brief, flag the
  conflict. Do not silently pick one.
- Anything about the code (ADRs, architecture, runbooks) is committed in `docs/`.
  Anything about the product (requirements, scope, agreements, domain analysis)
  lives in Confluence, and a committed copy becomes a stale second authority.
  Design specs (`docs/superpowers/specs/`) are committed because comments cite
  them; plans and handoff prompts are gitignored (TYRE-128).
