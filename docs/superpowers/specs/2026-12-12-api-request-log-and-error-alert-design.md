# The API's request log, panic recovery and error alert

Date: 2026-12-12. Ticket: TYRE-507 (Task, High; run queue row 52,
`docs/implementation-order.md`), parent TYRE-10. Requirements: NFR-OBS-001,
NFR-OBS-003, NFR-PRV-007 and NFR-CST-005 (SRS Part 4 v12, 7.6 to 7.11),
FR-AUD-004 as the refusal lines already carry it;
ADR-0002 (POPIA), ADR-0012 (the error envelope), ADR-0025 (the daily job's
alert, which this one sits beside). Ruling: U299 (12 Dec 2026) puts this
before build 3. Status: approved by the owner on 12 Dec 2026.

## Intent

The API writes no line per request, has no request id and no recover
middleware (`api/internal/httpapi/httpapi.go:81-98`), logs a 500 with the
error alone (`api/internal/httpapi/refusal.go:335`, `:363`), and nothing in
Azure alerts on an API error: the one log alert is the daily job's
(`infra/platform.bicep:471`). Once drivers submit on production, a failing
submit or a panicking handler is invisible until someone phones in.

This change makes every request leave one structured line, ties every line a
request writes to one request id (NFR-OBS-001), turns a panic into the
envelope's 500, and emails the owner within minutes of any API `ERROR` line
on staging or production (NFR-OBS-003, error rate). It logs no personal
information (NFR-PRV-007).

## The change

### D1. The request id

Every request gets an id the API generates, a random UUID
(`github.com/google/uuid`, already a dependency). An inbound `X-Request-Id`
is ignored (lead's call 1). The id is:

- put in the request's context before anything else runs;
- sent back in the `X-Request-Id` response header, on every response,
  404, 405, refusals and the panic's 500 included;
- added to every log line written with that context (D2).

### D2. Every line a request writes carries the id

`serve()` installs, as the default logger, the JSON handler it uses today
(`api/cmd/api/main.go:251`) wrapped in a handler that adds `request_id` to a
record when the record's context holds one, and passes every other record
through unchanged (lead's call 2). Every log call on a request path already
passes the context (`slog.*Context`, `slog.Log(ctx, ...)`), so the refusal
lines, the 500 lines and the handlers' own lines all gain the id with no
change at the call site. Startup lines and the daily job's lines have no
request and carry no `request_id`.

### D3. The request line

One middleware, registered first in `New`, ahead of `securityHeaders`, so a
404, a 405, a refusal from `requireActor` and a recovered panic all pass
through it. After the handler returns it writes one line, message
`request`, with exactly these fields:

| Field | Value |
| --- | --- |
| `method` | the request's method |
| `route` | chi's route pattern (`/api/vehicles/{vehicleID}`), never the raw path; `""` when no route matched |
| `status` | the status written, 200 when the handler wrote a body without one |
| `duration_ms` | whole milliseconds from the middleware's entry to the handler's return |
| `request_id` | D1's id, by D2's handler |
| `tenant` | the identity's tenant id, only when `requireActor` accepted an identity |

Its level is `INFO` below 500, `ERROR` at exactly 500, and `WARN` for every
other 5xx (502, 503, 504: a dependency the client is told to retry, and the
503 back-pressure of the photograph upload slots). A 500 therefore always
leaves an `ERROR` line, even where the code that wrote it logs nothing.

`/healthz` and `/readyz` write the line only when their status is 500 or
above (lead's call 6).

The line carries no client address, subject, user, session, header, query
string or body field (NFR-PRV-007, lead's call 4). `tenant` is the value the
refusal lines already log under that name (`actorAttrs`,
`api/internal/httpapi/actor.go:143`).

### D4. Recovering a panic

A recover middleware sits directly inside D3's, so D3 sees the 500 it
writes. On a panic it:

1. re-panics `http.ErrAbortHandler`, which `net/http` uses to abort a
   response on purpose, and does nothing else for it;
2. logs one `ERROR` line, message `handler panicked`, with the panic value's
   Go type, the value's text only when it is a `runtime.Error` (whose text
   Go writes, not the request), and the goroutine's stack (lead's call 5);
3. writes the envelope's 500 (`internal`, the message every other 500
   carries) through `writeError`, unless the handler had already written a
   status, in which case it writes nothing more.

The rule that request handling does not panic (`api/CLAUDE.md`, Conventions)
stands; this is the net under it.

### D5. The 500 lines in refusal.go

`actor setup failed` and `actor transaction failed` name the failure by
`store.FailureAttrs` (SQLSTATE and constraint, or the Go type) and the route,
and no longer by the error's text, which in this schema can name a person
(`db/migrations/000060_per_trip_assignment.up.sql:148`; lead's call 3). Each
carries `request_id` by D2.

### D6. The alert

`infra/platform.bicep` declares `alert-tyre-api-errors-<env>`, a
`scheduledQueryRules` rule beside `dailyJobAlert`, emailing the same
`ag-tyre-owner` action group. Its query reads `ContainerAppConsoleLogs_CL`
for the API's container app (`ca-api-<env>`, `infra/app.bicep:72`), parses
`Log_s` as JSON as the daily job's rule does, and counts rows whose `level`
is `ERROR`. It fires on one or more such rows, is evaluated every 5 minutes
over the last 15, resolves itself, and skips query validation for a new
environment as the daily job's rule does (lead's call 7). It is declared for
both environments by the template's `env` parameter, as the daily job's is.

A lint holds the rule's container app name to `infra/app.bicep`'s API name
and its level value to what `log/slog` writes for `slog.LevelError`, in the
manner of `scripts/check-job-log-contract.mjs`, and runs in `make lint` and
CI beside it.

### D7. The runbook and the architecture note

`docs/runbooks/environment-release.md` gains a section, "The API error
alert (TYRE-507)", holding:

1. **The platform apply.** Bring-up step 4's what-if, which lists one
   Create, `alert-tyre-api-errors-<env>`, and nothing else; then its apply.
2. **The check that fires it once on staging** (lead's call 8). A revision
   of `ca-api-staging` whose `TRUSTED_PROXY_HOPS` does not parse exits at
   startup with an `ERROR` line (`api/cmd/api/main.go`, `trustedProxyHops`),
   while the live revision keeps serving. The alert's email arrives within
   the next evaluations; the variable is then set back to `1`, a healthy
   revision takes over, and the "resolved" email follows. The section gives
   each command, what each prints, and how to confirm the live revision
   served throughout.
3. **The read.** The last two hours of the API's `ERROR` lines, parsed as
   the alert parses them, and how to find every line of one request by its
   `request_id`.
4. **Production** (lead's call 10). The platform template is applied
   whole, so `alert-tyre-api-errors-prod` is a Create in the first
   production platform apply run from a commit that carries this change,
   beside whatever that apply's own step expects. The section says so, and
   `docs/implementation-order.md`'s ordered list for production's next
   promotion gains a step after the migration job's platform apply (today
   step 5): the API error alert's what-if and apply, when no earlier step's
   apply has already created it. No firing check on production.

`docs/architecture.md` gains a short Observability section: the request
line, the request id, the recover middleware, the two alerts and what each
covers; that the request line and the 500 lines carry no personal
information; and that the refusal lines carry the client address and the
identity FR-AUD-004 records, which the request id now joins to the request
line (lead's call 9).

## Checks

Go tests, each failing first:

1. A request is logged once, with its route pattern (not the raw path with
   ids), method, status, a numeric `duration_ms` and the `request_id` the
   response's `X-Request-Id` header carries; and two requests get different
   ids.
2. A 404 and a 405 are logged with `route` `""` and their status, and carry
   the header.
3. A request `requireActor` accepts is logged with its `tenant`; one it
   refuses is logged without `tenant`.
4. A handler that panics answers 500 in the envelope (`internal`), is
   logged at `ERROR` as `handler panicked` with the request id, and its
   request line is `ERROR` with status 500. `http.ErrAbortHandler` is
   re-panicked, not answered. A panic after the handler wrote its status
   writes nothing more.
5. The 500 line of `writeActorTxError`'s default arm carries the request id
   and the route, and does not carry the error's text.
6. No `Authorization` header value, cookie, query string or body field
   reaches any line a request writes, checked on a request that sends each
   with a recognisable marker value, on a 2xx, a refusal and a panic. The
   token marker sits in the token's payload claims (an email) and its
   signature, not its `kid`: the bearer refusal logs a key id by design
   (`api/internal/bearer/bearer.go`, `LogAttrs`), and a key id names no
   person.
7. A line written with no request in its context has no `request_id`.
8. `/healthz` and `/readyz` write no request line on 200, and `/readyz`
   writes one on 503.
9. The lint of D6 fails on a changed container app name or level value, by
   its own `--self-test`, as the job's lint does.

`make check` exits 0.

## Non-goals

- **An external error tracking service** (NFR-OBS-002). The alert names
  the time; the request id finds the lines.
- **The rest of NFR-OBS-003**: submit failure rate, notification delivery
  failure and availability alerts. A failing submit is a 500 and alerts
  through D6.
- **Sampling** (NFR-CST-005) beyond the probe routes. At pilot volume one
  short line per request is small; sampling waits for volume.
- **Showing the request id in the web app**, or exposing the header over
  CORS.
- **Changing what other `ERROR` lines carry**, beyond D5. They gain
  `request_id` by D2 and nothing else.
- **Tracing** (OpenTelemetry or Application Insights).

## Release

The Go change ships with the merge's deploy. The alert is a platform apply,
a release step on the PC: staging's apply and firing check after the merge
(D7 steps 1 to 3), production's in the first production platform apply that
carries this change (D7 step 4, lead's call 10).

Cost: one log search alert rule per environment at a 5-minute frequency,
listed by Azure at about US$1.50 a month each, so about US$3 a month for
both; the request lines add a few megabytes a month of Log Analytics
ingestion at pilot volume.

## Lead's calls

1. **The API generates every request id and ignores an inbound one.** A
   caller-chosen id lets a client collide or forge the id that ties our own
   lines together, and log content from a caller is untrusted input (OWASP
   Logging Cheat Sheet, "Data to exclude" and "Event data sources",
   cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html).
   chi's `middleware.RequestID` trusts the inbound header
   (github.com/go-chi/chi/blob/master/middleware/request_id.go), which is
   why it is not used. `X-Request-Id` is the header name chi and most
   platforms use.
2. **The id reaches every line through a context-aware `slog.Handler`.**
   Wrapping a handler to add attributes from the context is the pattern the
   Go team documents for `log/slog`
   (github.com/golang/example/tree/master/slog-handler-guide, "the Handle
   method"; pkg.go.dev/log/slog, "Contexts"), and every request-path log
   call here already passes its context, so no call site changes.
3. **The 500 lines name the failure, not its text.** NFR-PRV-007 excludes
   personal information from every application log, and a Postgres message
   raised in this schema can name a person
   (`db/migrations/000060_per_trip_assignment.up.sql:148`). The daily job
   and the after-event exception pass already log through
   `store.FailureAttrs` for that reason (`api/internal/store/failure.go:10`).
   The request id and route then lead to the failing request.
4. **The request line carries the tenant and nothing that names a
   person.** The tenant id names a company and is already logged on every
   refusal line; the client address, subject and session are left out
   (NFR-PRV-007).
5. **The recover middleware follows chi's `Recoverer`**: it re-panics
   `http.ErrAbortHandler` (pkg.go.dev/net/http#ErrAbortHandler) and logs the
   stack (github.com/go-chi/chi/blob/master/middleware/recoverer.go). It
   writes our envelope rather than chi's bare 500 (ADR-0012), and logs a
   panic value's text only when Go's runtime wrote it.
6. **The probe routes log only a 5xx.** Container Apps probes `/healthz`
   every 30 seconds and `/readyz` every 10 per replica
   (`infra/app.bicep:138-155`), about 350,000 lines a replica a month that
   say nothing; NFR-CST-005 asks that routine successful requests are not
   logged at volume. A failing probe is still logged.
7. **The alert fires on one `ERROR` line in a 15-minute window evaluated
   every 5 minutes.** Azure's log search alert takes a window up to two days
   and a frequency from one minute
   (learn.microsoft.com/azure/azure-monitor/alerts/alerts-create-log-alert-rule);
   the window is three evaluations long so a line that reaches the
   workspace a few minutes late is still counted, the ingestion delay the
   daily job's rule allows for (`infra/platform.bicep:481-483`). A stateful
   rule emails once per firing and again when it resolves, so a burst of
   errors is one email. Filtering on `ContainerAppName_s` keeps the daily
   and migrate jobs' lines out (learn.microsoft.com/azure/container-apps/log-monitoring).
8. **The firing check uses a revision that fails at startup.** In single
   revision mode the active revision is not deactivated until the new one is
   ready (learn.microsoft.com/azure/container-apps/revisions, "Single
   revision mode"; `infra/app.bicep:83`), so staging keeps serving while
   the bad revision writes a genuine API `ERROR` line. It adds no route or
   switch to the API that could produce an error on demand.
9. **The refusal lines keep what they log.** They log the client address
   and the subject, user and session because FR-AUD-004 makes the refusal
   line the record of a token the API refused
   (`api/internal/httpapi/actor.go:75-78`, `actorAttrs` at `:139-152`), a
   contract an earlier spec set ("Logging a refusal"). That this change
   leaves those fields off the request line is data minimisation for a line
   written on every request, not a finding that the refusal lines break
   NFR-PRV-007. The request id joins a refusal line to its request line,
   which adds nothing a refusal line does not already hold. Whether a
   refusal record belongs in the application log at all is the earlier
   spec's question and not this ticket's.
10. **Production gets the alert from the first platform apply that carries
    it.** `infra/platform.bicep` is one template applied whole by
    `az deployment group create` (runbook, bring-up step 4), so no apply can
    leave out one resource; the runbook and the ordered list say where it
    first appears instead of claiming a what-if of "one Create" that
    production's catch-up may never show (`docs/implementation-order.md`,
    Blocked on people).

## Left to the builder

- Where the context handler and the middleware live (`internal/httpapi` or
  a small package of their own), and how the tests capture log output
  without racing on the process-wide default logger.
- How the status is captured (chi's `middleware.WrapResponseWriter` keeps
  `http.Flusher` and the rest, and is the expected choice).
- The exact KQL, the rule's severity (the daily job's is 1) and its
  description text.
- The lint's file name and its self-test cases.
