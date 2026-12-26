# api/

Go, `net/http`, `chi` and `pgx`. It does sign-in, tenant context and moving bytes. It
makes no decision about tyres and no arithmetic on money.

## A handler

```go
ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
    if err := require(a, auth.ViewFleet); err != nil {
        return err
    }
    // every query on tx
    return nil
})
if !ok {
    return
}
```

`withActor` binds the tenant and the person inside one transaction. A query outside `tx`
has no tenant and returns nothing, which looks like missing data.

Three questions for every route:

1. **What may this person do?** Ask with `require(a, auth.SomeCapability)`. Never test a
   role's name.
2. **Whose rows may they see?** Row security keeps tenants apart. It does not keep depots
   apart. A route about a unit, or about anything that belongs to one, must refuse a unit
   outside the person's depots with a 404, whether it reads or writes. `scope.go` has the
   helpers. Add a test that calls the route as a manager of another depot.
3. **What does a refusal say?** Use `writeError`, with a code the web can turn into words.
   A missing or inactive row and another tenant's row get the same answer.

Tenant work with no person behind it uses `store.InTenantTx`: the daily job and the pass
that runs after a write. Never use it to avoid a capability check.

## What goes over the wire

- Money is read as text into a `string` and sent as a JSON string.
- Hidden money is `null`, and the body carries `moneyVisible`. Never `0`.
- A figure comes from a SQL column. SQL picks the rows and works out the limits and the day they
  hold for, and the handler passes them on.
- An open tab or an installed app runs the old web code until it reloads. Add a field, move the
  web to it, then remove the old one in a later production release.
- Limit text by characters (`utf8.RuneCountInString`), as the database and web do.
- Text bound for a SQL cast goes through `castableUUID`, `isISODate` or a parse into a type
  no wider than the cast's (`int32` for `int4`). A new shape joins the agreement tests
  beside `TestDateChecksAgreeWithTheCast`.

## Sign-in on this machine

`-tags devheader` compiles in a resolver that trusts request headers, for local runs and
tests only. The release image is built without it. Put a new dev-only path behind the tag, and add
its name to `scripts/check-release-binary.sh`, which finds only the names it lists.

## Slow work inside a transaction

A transaction holds one of the pool's few connections. Put a deadline on anything in it
that waits on another service, and limit how many can wait at once. `photos.go` shows how.

## The daily job

`api job daily` runs one transaction per tenant, with each step in its own savepoint. A new
step is one SQL statement added to `DailySteps`. Its log lines carry `job` and `event`,
and never an error's text.

## Go

- Log with the request's context. A failure line carries `store.FailureAttrs(err)`, never
  the error's own text, which can hold a person's name.
- Tests use `testify/require` against a real Postgres, and a table when cases differ only in input
  and answer. Run them with `make api-test`. A bare `go test` skips every database test and still
  prints `ok`. One test may run on the host with the three `TEST_` URLs set, and `-v` read for SKIP.
- See a new test fail with the feature removed, and check that a control's own figure is
  not empty before you compare with it.
