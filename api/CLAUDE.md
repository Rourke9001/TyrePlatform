# api/

Go. Deliberately thin — auth, tenant context, transport, sync reconciliation.
Business rules belong in `db/`.

## Stack

`net/http` + `chi` + `pgx`. **No ORM, no web framework.** The ORM ban is not
taste: RLS needs `app.tenant_id` bound transaction-locally (`set_config(...,
true)`, never `SET LOCAL`, which cannot take a bind parameter) in the same
transaction as the queries, and an ORM's connection pooling actively hides which connection a
query lands on. That is the one bug in this product that is existential.

## The pattern every handler follows

```go
ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
    if err := require(a, auth.ViewFleet); err != nil {
        return err
    }
    // ... every query on tx, never on pool ...
    return nil
})
if !ok {
    return
}
```

`withActor` (`internal/httpapi`) resolves the actor inside the tenant-bound
transaction — `internal/store.InActorTx` owns that dance, and its doc comment
is the canonical statement of why it is shaped that way — and owns the
401/403 vocabulary: 401 means the request names no one, 403 means it names
someone who may not do this. A handler never writes its own refusal: every
refusal in the package goes through `writeError`, so one JSON envelope
covers the whole API (ADR-0012).

A handler asserts what it needs with `require(a, auth.SomeCapability)` and
returns the error; it never tests `a.Role` against a role name. Two roles can
hold the same capability today (`auth.RoleController` and
`auth.RoleDepotManager`, FR-AUT-008), and a role added later must not need a
sweep through every handler to keep working (ADR-0011).

When a read's breadth depends on role, choose the source relation from
`a.Scope()`, never from the role name: the depot-narrowed view is the
default, and `auth.ScopeTenant` is the only thing that widens it — see
`listVehicles`. The one exception is the depot list, which widens by
capability: a `ManageAssets` holder names destinations for writes and reads
every active depot (FR-AUT-023, U90, `listDepots`).

`internal/store.InTenantTx` is for tenant-scoped work with no actor to
resolve. Its callers are the daily job (`internal/job`), which binds each
tenant with no actor, and the after-event exception pass
(`internal/httpapi/evaluate.go`), which submit, void, remove and rotate run
only after their own actor transaction has passed its capability check and
committed. It binds no actor, so its closes read as the system's (TYRE-243
D3). Every other handler binds an actor through `withActor`. Do not reach
for `InTenantTx` to skip a capability check.

If you find yourself querying `pool` directly inside a request, stop. That
query runs with no tenant context and returns nothing — which looks like a
data bug and is actually a missing transaction.

## Who a request is: the bearer resolver and the dev header resolver

A request names its user through `httpapi.ActorResolver`. Production has one
implementation, `internal/bearer`: it validates the Entra External ID access
token and hands `withActor` a subject and a tenant claim, which
`store.InActorTx` proves under RLS (ADR-0016). With no `AUTH_*` set there is
no resolver and every `/api` call answers 503 `auth_unavailable`.

The dev resolver supplies a **user** as well as a tenant. Locally, anyone
who can send a header is anyone, in any tenant, so the capability gate is
decorative in development: a development convenience with the blast radius
of an authentication bypass. It is compiled only with `-tags devheader`
(U103). `make api-test`, `make api-run`, vet, staticcheck and CI all pass
the tag; the release image does not. The Dockerfile's build stage runs
`scripts/check-release-binary.sh` on the binary the image ships, so the
image does not build if that binary names either header, and `make
api-release-check` (in `make lint`) and CI build that stage. The
`CONTAINER_APP_NAME` veto in `devHeaderEnabled` stays as a second layer, on
the variable's presence, not its value; ADR-0011 records why. Give your
editor the `devheader` build tag, or it will not see the tests.

## Photographs' bytes

A photograph's bytes go through `httpapi.PhotoStore`, never through the
database (ADR-0026, TYRE-152). The upload reads its body first, under a
deadline of its own, then records the row and writes the blob inside one
transaction, so a failed store write rolls the row back. That transaction
holds a pool connection, so only three uploads a replica may hold one at a
time (`photoUploadSlots`, taken before `withActor`; the fourth gets a 503),
and the store write is bounded at 10 seconds with the SDK's own retries off
(`photostore.newAzure`), since the phone's queue is the retry (spec D4's
rider). Production uses `internal/photostore`'s Azure store under the API's
managed identity; the directory store a local run writes to is compiled only
under `-tags devheader`, as the header resolver is, and the release-binary
check refuses a binary that names `PHOTO_STORE_DIR`.

## Money over the wire

Money numerics are scanned as `text` into a Go `string` and emitted as a
JSON **string**. Never a JSON number: most parsers decode that to an IEEE
double, and the acceptance gate is cent-exactness. `"1218.78"`, not
`1218.78`. No decimal library exists in `api/` and none is wanted: Go never
does arithmetic on money; `tyres.go` is the shape to copy.

## Analytics reads

The B7.2 routes (`exceptions.go`, `valuation.go`, `analytics.go`,
`dashboard.go`) relay the database's views and never compute a figure:
every count, sum and percentage is a SQL column, and where an actor's
depots must be summed it is `sum()` in the same statement (spec U25). Three
helpers in `scope.go` compose scope the way `unitSource` does: `unitScope`
for anything keyed by vehicle, `aggregateScope` for the TENANT/DEPOT
aggregate views, and `depotRowsScope` for the itemised DEPOT reading. All
three take the optional `?depot=` as `$1`, always, so a caller cannot
forget it.

Each response says which clock its rows are judged on (`judgedAt`: the
sheet's `submitted_at` for exceptions, today for the register, the tenant's
calendar for spares and unit status) and whether money is shown
(`moneyVisible`). Aggregate money is `null` when hidden, and a sum is
`null` when no member of the group is valued on that side. The estate's
`totalValue` is `null` only when neither side has a valued member, that is
when `unvaluedCount` (tread) and `casingUnvaluedCount` both equal
`tyreCount`; `moneyVisible` tells hidden from unvalued (spec U36, 000049).
The one aggregation written in Go's SQL is the estate as-at `GROUP BY` in
`loadEstate`, and a test pins it to `app.v_estate_valuation` at today, at
the six levels the endpoint serves, on the seed and on a planted tenant
with a group for each null case, so the copy cannot drift. The view's
`OPERATING_GROUP` level is served by no route (U280).

## The job subcommand

`main` only dispatches: no argument serves, `job daily` runs the daily job,
and anything else exits 2 without serving, so a mistyped template never
starts a server inside a job (ADR-0025). `api job daily` lives in
`internal/job`. It reads `DATABASE_URL` alone, an `app_job` DSN, opens a
pool of 2 set in code, lists the ACTIVE tenants through
`app.active_tenant_ids()`, the one statement it runs with no tenant bound,
and runs each tenant's steps in one `InTenantTx` behind a per-tenant
advisory lock, each step in a savepoint of its own, so a failed step rolls
back only itself and the tenant is still logged as failed (TYRE-243 D3).
The steps are `generate_inspection_tasks` and `evaluate_exceptions`.
Under the lock it asks the listing again and skips a tenant the listing
does not name, one that left ACTIVE after the first read.

Every line it writes is JSON with `job` and `event` fields, and
`scripts/check-job-log-contract.mjs` holds the success line to the alert's
query in `infra/platform.bicep`. Nothing outside `internal/job` writes a
line with a `job` field. A failure line carries the SQLSTATE and
constraint, or the Go type, never the error's text, which in this schema
can name a person (NFR-PRV-007); `store.FailureAttrs` names it, for the job
and the after-event pass alike. A new daily step is an entry in
`DailySteps`: one SQL statement that returns the rows it created. Which
day it is for a tenant stays in SQL.

## Conventions

- `context.Context` first parameter, always.
- Errors are values. `fmt.Errorf("fetching vehicle %s: %w", id, err)`. No panic
  in request handling.
- Log with the request's context (`slog.*Context`), so the line carries
  `request_id`. A handler's panic is recovered as a logged 500, which is a net,
  not a licence (`docs/architecture.md`, Observability).
- Accept interfaces, return structs. Define interfaces where they are consumed.
- Table-driven tests with `testify/require`. Integration tests hit a real
  Postgres, never a mock — a
  mocked database cannot fail an RLS policy, which is the thing worth testing.
- Handlers stay dumb. If a handler is making a business decision about tyres,
  that decision belongs in SQL.
