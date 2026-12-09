# Design: transfer a tyre between depots, and the depot list by purpose (TYRE-100, TYRE-372)

Ticket TYRE-100, found at the B5 slice 2 close-out, with TYRE-372 riding in
the same pull request as the pilot audit paired them (U147, items A20 and
B12; TYRE-100 comments 13905 and 14257, TYRE-372 comment 13959). TYRE-372
folds in TYRE-365, two missing Go tests (TYRE-372 comment 13685). The run
queue launches them together (`docs/implementation-order.md`, row 15). The
owner's answers of 9 Dec 2026 are under "The owner's answers".

**Requirements touched:**

- FR-FIT-011: a transfer between depots records origin, destination,
  timestamp and actor. In the POC since U58 (Appendix H.1, FIT row).
- FR-FIT-014 and DR-011: lifecycle events are append-only.
- FR-FIT-016 and BR-FIT-006: backdating, no earlier than the tyre's last
  movement, with a reason.
- FR-TYR-012: a tyre's current location is a unit and position, or a depot.
- FR-TYR-015: a tyre's history shows every lifecycle event.
- FR-AUT-023: the depot list by purpose (U90). TYRE-372 builds it.
- FR-AUT-004, FR-AUT-006, FR-AUT-008: depot assignment and who is narrowed
  by it.
- FR-DSH-011: the dashboard's depot filter.
- NFR-SEC-006: the server decides, the client only presents.
- Rules 1, 3 and 6 of CLAUDE.md.

**No SRS change is proposed.** FR-AUT-023 is in SRS Part 2 already, and the
FR-AUT-008 erratum TYRE-372 asks for was applied on 21 Oct 2026 (TYRE-372
comment 14003; Decisions of Record D6 to D7, section D). Appendix C.1 lists
state transitions, and a transfer changes no state. Section 5.1 names
tyre event types with "incl.", so a new type contradicts nothing.

## Intent

A tyre in stock sits at a depot or a store. Tyres move between them on a
bakkie without ever being fitted, and today nothing records that. Every
write that sets `app.tyre.current_depot_id` is part of some other act: a
receipt, a removal, a return to stock, a dispatch
(`db/migrations/000067_*.up.sql:1157-1159`, `:1261`). So after a physical
move the record names the wrong depot, and stays wrong until the tyre is
fitted. A tyre back from the retreader has no depot at all, because
`app.log_retread_return` clears it (`000067:1527`).

The register cannot show the problem either. Its rows carry no location
(`web/src/fleet/tyres/TyreList.tsx:150` says so).

The depot list has a second gap. `GET /api/depots` answers every active
depot in the tenant to anyone holding `ViewFleet`
(`api/internal/httpapi/units.go:609-620`). A technician is scoped to their
own depots and should never be told the names of the others (U90,
FR-AUT-023).

So this pull request adds one write, `app.transfer_tyre`, with its route and
a Transfer control on the register. It shows each tyre's location in the
register and each transfer in the tyre's history. And it narrows the depot
list for an actor without `ManageAssets`.

## The owner's answers (9 Dec 2026)

Put as one question and a list of defaults. The owner took the
recommendation and accepted every default. Recorded on TYRE-100 as U286,
comment 14553.

1. **One tyre at a time.** A Transfer control on the in-stock row of the
   register. Moving several tyres in one step is not built here.
2. **Only an `IN_STOCK` tyre transfers**, as the ticket says. A removed
   casing is returned to stock first.
3. **The register gains a Location column** naming the depot or store a
   tyre sits at.
4. **A transfer takes a day**, as Return to stock does. Today by default,
   and an earlier day records why.
5. **History reads "Transferred from A to B".**
6. **A tyre in stock with no depot on record can be transferred.** That
   places it. A tyre back from the retreader is the common case.
7. **A technician with no assigned depot gets an empty depot filter**
   (TYRE-372, U90).

Settled before this run, and not asked again:

- Any `ManageAssets` holder may transfer any in-stock tyre in the tenant to
  any active depot or store, a depot manager included (U90; pilot audit
  B12, TYRE-100 comment 13905). The source tyre is not narrowed to the
  actor's depots, as no asset write is (D8; `000062_*.up.sql:294-297`;
  `api/internal/httpapi/tyres.go:125-133`).
- The move is a new append-only `tyre_event`, and `current_depot_id` is
  updated in the same transaction (pilot audit B12).

## Goals

- `app.transfer_tyre` moves an `IN_STOCK` tyre to an active `DEPOT` or
  `STORE`, writes one `TRANSFERRED` event carrying origin and destination,
  and updates `current_depot_id`, in one transaction.
- `POST /api/tyres/{id}/transfer` calls it, gated on `ManageAssets`, and
  answers 204.
- The register shows a Location column, and its in-stock rows offer
  Transfer. After a transfer the row names the new depot without a reload.
- The tyre history shows the transfer as "From A to B", or "To B" when the
  tyre had no depot on record.
- `GET /api/depots` answers an actor without `ManageAssets` only their own
  active depots, and a `ManageAssets` holder every active depot.
- The dashboard's depot picker offers a depot-scoped actor only their own
  depots whatever the endpoint answers, with a vitest that uses a
  depot-scoped `DEPOT_MANAGER`.
- TYRE-365's two Go tests exist, each seen failing against a planted
  widening first.
- DB tests prove a tenant cannot transfer another tenant's tyre, cannot
  name another tenant's depot, and cannot transfer a fitted tyre.

## Non-goals

- Moving several tyres in one step (U286, answer 1).
- Transferring a `REMOVED` casing, or a tyre at the retreader or the
  breakdown supplier (U286, answer 2).
- Narrowing the source tyre to the actor's depots. That is write-side depot
  scoping, deferred for every asset write (D8).
- Narrowing the register read by depot. `listTyres` leaves it open on
  purpose (`tyres.go:125-133`, TYRE-76).
- A filter of the register by depot or location (FR-TYR-014). The column
  only.
- A guard against a raw `UPDATE` of `current_depot_id` as the app role.
  `app_rw` holds that column grant today (`000062_*.up.sql:446-451`), and
  `app.tyre` joins the write list after the pilot (ADR-0024, U281). A
  finding that only a raw statement reaches is a Minor and gets no guard
  (U282).
- A depot the tyre sat at on a past date. As-at reads keep using the
  current depot, as they do after a return or a dispatch.
- An unlogged-transfer safety net from inspections. An inspection sees
  fitted tyres only.
- Creating, renaming or retiring a depot from the app.
- A change to `GET /api/me`, or to any read other than `GET /api/depots`,
  `GET /api/tyres` and `GET /api/tyres/{id}/history`.

## Anti-goals

- An `UPDATE` or `DELETE` of any `tyre_event` row, in the function, in a
  test helper that outlives its rollback, or in a down migration (rule 3).
- A transfer that changes the tyre's `state`, its value, its
  `rand_per_mm`, its `last_tread_mm` or any fitment. The Appendix E
  valuations and the Appendix J counts stay exactly where they are.
- A second implementation of the placement or backdating rules. The
  function calls `app.place_movement` and `app.backdate_reason_ok`
  (`000067:144-203`), as Return to stock does
  (`docs/lessons.md`, 2026-11-25, one reader of a tyre's last movement).
- The client deciding who may transfer or which depot is valid. The web
  filters the picker for display, and the SQL refuses
  (`docs/lessons.md`, 2026-11-05).
- A depot name outside a technician's depots leaving the server by
  `GET /api/depots`, under any `?type=`.
- Anything in the capture flow, or any growth of the capture bundle.

## Constraints

- Rule 1. The function is invoker rights, so tenant RLS on `app.tyre`,
  `app.depot` and `app.tyre_event` binds it. Another tenant's tyre or depot
  is "not found", never "forbidden". The history view stays
  `security_invoker = true` when it is replaced (check 8b).
- Rule 3. The transfer is an `INSERT` into `app.tyre_event` and nothing
  else touches that table.
- Rule 6. `occurred_at` is the UTC instant `app.place_movement` answers for
  the tenant's day.
- Business rules live in SQL with a test in `db/tests/`. Go validates the
  request shape, checks the capability and relays refusals
  (CLAUDE.md, Where logic belongs).
- Applied migrations are immutable. The work is one new pair, 000075, and
  its round-trip catalogue (`db/CLAUDE.md`, Schema changes are migrations;
  `scripts/provision-tenant.test.sh`, step 17).
- The down migration restores 000074's schema: the old vocabulary check,
  the old view, no function. It deletes no event. With a `TRANSFERRED` row
  present the old check cannot be re-added and the down fails, as
  `000032_*.down.sql:2-3` already accepts for its own type.
- Test data is planted in a rolled-back transaction or in a planted
  tenant. Go tests and e2e never write BAC's rows
  (TYRE-365's definition of done).
- ADR-0015 and ADR-0020 decide the styling of the new column and form.
  The form reuses the kit the Dispatch and Return controls use.

## Approaches

### The transfer

**A. A new function and a new event type. Chosen.**
`app.transfer_tyre` beside `app.return_tyre_to_stock`, writing a
`TRANSFERRED` event with `from_state` and `to_state` both `IN_STOCK`. One
row tells the whole move, the history names it for what it is, and every
rule about dates comes from the helpers the other movements use. The cost
is a vocabulary check to widen and a view to replace.

**B. Widen `app.return_tyre_to_stock` to accept an `IN_STOCK` tyre.**
No new type and no new route. But the event would read `RETURNED`, the
history view splits `RETURNED` on whether a retread job is cited
(`000071_*.up.sql:155-157`), and a third meaning would hide in that split.
Return to stock also takes its depot as optional, and a transfer with no
destination means nothing. Rejected: it saves a migration line and makes
the history lie.

**C. A dated location table**, one row per stay at a depot, as `fitment`
is for a position. It would answer "where was this tyre on 3 March". No
POC requirement asks that, and it would be a second record of location
beside `tyre_event` and `current_depot_id`, with its own RLS, grants and
exclusion rule to get right. Rejected for the POC.

### The depot list

**A. One endpoint, narrowed by capability. Chosen.** `listDepots` adds a
predicate on `app.v_actor_depot` when the actor lacks `ManageAssets`.
FR-AUT-023 draws the line at that capability, so the code draws it in the
same place.

**B. Two endpoints**, one for filters and one for destinations. Every
destination picker is already behind a `ManageAssets` route, so the second
endpoint would answer the same rows to the same people. Rejected.

**C. Narrow by scope, not capability**, so a depot manager also gets only
their own depots from the server. That breaks the transfer and dispatch
pickers for a depot manager, who may send a tyre to any depot (U90).
Rejected. The dashboard picker narrows a depot manager on the client, which
is presentation of a list they are entitled to (NFR-SEC-006).

## The design

### Database: migration 000075

**The vocabulary.** `tyre_event_type_in_vocabulary` gains `TRANSFERRED`
(the check is dropped and re-added, as `000032_*.up.sql:83-86` did).
`state_change_carries_to_state` (`000030_*.up.sql:57-58`) is not touched:
a transfer carries `to_state = 'IN_STOCK'`.

**The function.**

```
app.transfer_tyre(p_tyre uuid, p_to_depot uuid,
                  p_occurred_on date DEFAULT NULL,
                  p_backdate_reason text DEFAULT NULL) RETURNS void
```

plpgsql, invoker rights, `SET search_path = app, pg_temp`. In order:

1. Lock the tyre row `FOR UPDATE`. Not found is `TY012`,
   "no such tyre in this fleet".
2. A state other than `IN_STOCK` is `TY012`,
   "this tyre is %s; only a tyre in stock is transferred".
3. `p_to_depot` is required. NULL or not found is `TY014`,
   "no such depot in this fleet". A depot that is not an active `DEPOT` or
   `STORE` is `TY014`, "%s is not an active depot or store", the words
   Return to stock uses (`000067:1143-1146`).
4. A destination equal to the tyre's current depot is `TY014`,
   "this tyre is already at %s".
5. `app.backdate_reason_ok(p_occurred_on, p_backdate_reason)`, then
   `stamp := app.place_movement(p_occurred_on, ARRAY[p_tyre])`.
6. `UPDATE app.tyre SET current_depot_id = p_to_depot`. State is not
   written.
7. `INSERT` one `tyre_event`: type `TRANSFERRED`, `occurred_at = stamp`,
   `from_state` and `to_state` `IN_STOCK`, `reason` the trimmed backdate
   reason or NULL, and payload
   `{"from_depot_id": <old depot or null>, "depot_id": <p_to_depot>}`.

`depot_id` is the destination because the history view already resolves
that key to a name (`000071_*.up.sql:109-112`, `:161-162`). The actor is
the event's `created_by`, which defaults to the bound actor
(`000017_*.up.sql:265-271`). The `tyre_audited` trigger records the depot
change in `audit_log` with no extra code (`000056_*.up.sql:89-91`).

A `to_state` that is not NULL makes the transfer a movement to
`app.last_movement` (`000067:98-101`), so a later movement cannot be dated
before it, and it cannot be dated before an earlier one. That is
FR-FIT-016 with no new code.

**The history view.** `app.v_tyre_history` is replaced, still
`security_invoker = true`, with three changes and no others:

- a new last column `from_depot_name`, the name of the payload's
  `from_depot_id`, read through the same guarded cast the other payload
  keys use (`000071_*.up.sql:158-170`);
- a `TRANSFERRED` event's `reason` is its backdate reason, so it comes out
  in `backdate_reason` and not `reason`, as a return to stock's does
  (`:126-127`);
- `kind_rank` gives `TRANSFERRED` the rank the two returns have (5).
  Placement never lets two movements of one tyre share an instant, so the
  rank only has to exist.

**Tests, `db/tests/004_tests.sql`, a new section 91**, in the shape of
section 41 (`:4499-5065`), rolled back:

- a transfer moves the depot, leaves the state, and writes one event with
  both depot ids and the stamp;
- a tyre with no depot transfers, and its event's `from_depot_id` is null;
- each refusal above, asserting the SQLSTATE and the message, since two
  branches share each code (`docs/lessons.md`, 2026-09-01);
- a fitted tyre and a removed casing are both refused;
- as another tenant, the tyre is "no such tyre in this fleet"; as the
  tyre's tenant naming another tenant's depot, "no such depot in this
  fleet"; and after both, the tyre's row and event count are unchanged;
- an earlier day with no reason is refused, one with a reason lands, a
  day before the tyre's last movement is refused, a future day is refused;
- a movement dated before the transfer is refused afterwards;
- the history view shows the entry with both depot names;
- a closing "nothing section 91 staged outlives its rollback".

Checks 7, 8 and section 59 must pass unedited.

### API

**`POST /api/tyres/{tyreID}/transfer`**, handler `transferTyre` in
`tyres.go` beside `returnTyreToStock` (`:609-663`), registered beside it
(`httpapi.go:165-170`).

- Body `{toDepotId, occurredOn?, backdateReason?}`. `toDepotId` is a
  required UUID, `occurredOn` a date, both validated before the
  transaction opens (ADR-0013 decision 5).
- Gate: `require(a, auth.ManageAssets)`.
- Call: `SELECT app.transfer_tyre($1, $2, $3::date, $4)`.
- Answer: 204, no body. Refusals reach the client through
  `refusalForPgError` unchanged: `TY012` and `TY014` are 422 with the SQL
  message (`refusal.go:120-123`, `:258-281`).

`api/internal/httpapi/refusal_codes.json` names `app.transfer_tyre` under
`TY012` and `TY014`. No new code is minted.

**`GET /api/tyres`** gains `depotId` and `depotName` on each row, from a
left join of `app.depot` on `current_depot_id`. Both are null for a tyre
with no depot, for a fitted tyre, for a tyre in a disposal state
(`SCRAPPED`, `SOLD`, `LOST`), whose row keeps the depot it left from, and
for a tyre in stock whose depot on record is a supplier (Lead's call 13).
The
query decides that, not the client. The route is already gated on
`ManageAssets`
(`tyres.go:157`), so FR-AUT-023 allows the names.

**`GET /api/tyres/{id}/history`** gains `fromDepotName` on each entry
(`tyre_history.go:174-198`).

**`GET /api/depots`.** `listDepots` (`units.go:597-641`) keeps its
`ViewFleet` gate and adds, for an actor without `ManageAssets`,
`AND id IN (SELECT depot_id FROM app.v_actor_depot)`. The `?type=` filter
composes with it. The comment at `:609-610` is rewritten to cite
FR-AUT-023 and U90.

**Go tests.**

- Transfer: the happy path reads the tyre back at the new depot; each
  refusal as a table, in the shape of `TestReturnTyreToStockRefusals`
  (`tyres_test.go:1536`); a technician and a driver are refused 403; a
  depot manager assigned only depot A transfers a tyre from depot B to
  depot A, which pins the settled tenant-wide rule; another tenant's tyre
  is 422 "no such tyre in this fleet".
- Depots: a technician assigned depot A lists only A, with depot B, a
  store and a retreader also planted; a technician with no assignment
  lists nothing; a depot manager assigned only A and a controller list
  every active depot.
- Two existing tests change because the requirement did, not to make
  anything pass: the "depots admit a technician" row of
  `TestFitmentSurfaceEndpointsAreCapabilityGated` (`fitments_test.go:849`)
  stays 200, and `TestDepotsListForAnyFleetViewer`
  (`units_test.go:769-799`) is renamed and now expects an unassigned
  technician to list nothing.
- TYRE-365, on a planted tenant built with `plantDepotFixture`,
  `plantUser` and `assignDepot` (`httpapi_test.go:1078`, `:142`, `:1217`):
  a technician of depot A reads `GET /api/spares` with a spare at depot B
  planted and sees only A's; the same technician asks
  `GET /api/dashboard?depot=B` and reads nothing of B's
  (`scope.go:41-44`). Each is first run against a deliberately widened
  scope predicate, seen to fail, and the widening is removed. The
  implementer reports the two failing outputs for the PR body.

**ADR-0013** gets one dated line under its route table, as TYRE-326's is
(`docs/adr/0013-write-surface-contract.md:324-329`): the transfer route,
its handler, its body and 204.

### Web

**`web/src/api/tyres.ts`.** `Tyre` gains `depotId` and `depotName`. A
`transferTyre(id, body)` function sits beside `returnTyreToStock`
(`:227-232`). The history entry type gains `fromDepotName`.

**`TransferForm.tsx`** in `web/src/fleet/tyres/`, built as `DispatchForm`
is (`DispatchForm.tsx:26-53`): a depot picker, the `OccurredOnFields` the
Return control uses, and the server's refusal shown in its own words. The
picker reads `fetchDepots()` once, untyped, and shows active `DEPOT` and
`STORE` rows other than the tyre's own. That filter is display. A stale
picker that offers a retired depot gets the SQL refusal.

**`TyreList.tsx`.** The `IN_STOCK` case of `rowActions` (`:108-115`)
offers Transfer beside Dispose. `ActedOn` gains a `transfer` kind whose
message names the tyre and the destination. A success invalidates the
register query, so the row's Location changes in place. A new Location
column shows `depotName` for every row that has one: a tyre in stock, a
removed casing, and a tyre at the retreader or the breakdown supplier,
where the name is that supplier's. A fitted tyre is not at a depot and
says so in the words the row already uses. A disposed tyre shows the dash
its actions cell shows. A tyre in stock or removed with no depot shows the
register's usual absence text, never a blank cell and never a guess.

**History.** `factsOf` (`tyreHistory.view.ts:91-161`) gains a
`TRANSFERRED` case: "From A to B" when both names are present, "To B" when
only the destination is, then the backdate reason as the other movements
show theirs. `vocabulary.ts:402-420` gains the label "Transferred".

**Dashboard.** `DashboardFilters.tsx:42-52` already narrows by the actor's
scope and depots. The work is the test TYRE-372 names: a depot-scoped
`DEPOT_MANAGER`, with the endpoint stub answering more depots than theirs,
is offered only their own. The existing case at
`Dashboard.test.tsx:384-395` uses a depot-scoped controller; add the depot
manager or widen that case to name it.

**Vitest.** `TransferForm.test.tsx` in the shape of
`DispatchForm.test.tsx`: the picker leaves out the tyre's own depot and
the non-stock types, the body carries `toDepotId` and the day, an earlier
day asks for a reason, a refusal is shown. `TyreList.test.tsx`: an
in-stock row offers Transfer, the confirmation names the destination, the
Location column renders a name and the absence text. A history case for
each of the two wordings.

**e2e.** `web/e2e/fitments.spec.ts` gains a step in the Sandbox tenant: a
controller transfers an in-stock tyre and the row names the new location.
Sandbox has one stock depot today (`db/seeds/gen_seed_fixture.py:220`), so
the seed gains a `STORE` named "Sandbox Store" for the destination. BAC's
fixture rows are not touched.

## Lead's calls

Engineering questions settled here, each with its source.

1. **The request names a day, `occurredOn`, not an instant.** The pilot
   audit's paste-ready body says `occurredAt?` (TYRE-100 comment 13905).
   It predates TYRE-240, which moved every movement form to a day. Return
   to stock's request is `{depotId, occurredOn, backdateReason}` and its
   handler passes the instant as NULL (`tyres.go:609-613`, `:653-655`).
   The function takes no instant parameter at all, so the "day or instant,
   not both" refusal has nothing to refuse.
2. **`from_state` and `to_state` are both `IN_STOCK`**, not NULL. NULL
   would need `TRANSFERRED` added to the exemption in
   `state_change_carries_to_state`, and would drop the transfer out of
   `app.last_movement`, so a later fit could be backdated across it
   (`000067:98-101`). `app.tyre_in_estate_asof` reads the latest
   `to_state` and gets the right answer either way
   (`000016_*.up.sql:22`).
3. **No new SQLSTATE.** `TY012` is the movement functions' "this tyre
   cannot do that" and `TY014` their "that input is wrong", and both
   already map to 422 (`refusal.go:120-123`). Each new message is distinct
   and the tests assert it.
4. **Invoker rights, not the write list.** ADR-0024 puts `app.tyre` and
   `app.tyre_event` on the list after the pilot
   (`docs/adr/0024-trip-writes-run-as-a-definer-rls-binds.md:171-185`,
   U281). The function is created as `app.return_tyre_to_stock` is. Its
   migration revokes EXECUTE from PUBLIC and grants it to `app_rw`, as
   000067 does for its helpers (`000067:259-270`) and as the suite pins
   for each invoker function since (`db/tests/004_tests.sql:16292`).
   000067 names no grant for `app.return_tyre_to_stock` itself, so that
   function is not the model for the grant (red team, round 1).
5. **The depot row is not locked.** Return to stock and dispatch do not
   lock it either (`000067:1137`, `:1203`). A depot retired in the same
   instant as a transfer into it is a race the POC accepts on all three.
6. **The tyre's own depot is refused as a destination.** An event that
   moves nothing would be a false line in an append-only history.
7. **The view gains a column, not a second view.** One view feeds the
   history route, and the column is appended last so `CREATE OR REPLACE`
   can add it without a drop.
8. **The picker reads the untyped list and filters on the client**, as
   the dashboard filter does for the same two types
   (`DashboardFilters.tsx:13-16`, U85), since `GET /api/depots` takes one
   `?type=` per call.
9. **The register row carries `depotId` as well as `depotName`**, so the
   picker can leave the current depot out by id. Names are unique per
   tenant, but an id is what the write takes.
10. **`web/e2e/productionApi.ts` gets no entry.** It stubs reads only and
    answers every POST 404 (`:196-203`), and the production spec opens no
    tyre write.
11. **No ADR.** Nothing here is an architectural decision. The route
    follows ADR-0013, the grants follow ADR-0024 as it stands, and the
    scope rule is FR-AUT-023.
12. **The Sandbox seed gains one `STORE`.** If that moves a pinned Sandbox
    figure, the pin moves with it and the PR body says which. No BAC pin
    may move.
13. **Location by state.** U286 answer 3 settles a tyre in stock. For the
    rest the column says where the tyre is held, and nothing where it is
    not held. Removal sets the depot to the unit's home depot
    (`000067:644-649`) and dispatch sets it to the supplier (`000067:1261`),
    so both names are true. `app.dispose_tyre` changes the state only
    (`db/migrations/000031_tyre_lifecycle_functions.up.sql:162-226`), so a
    sold tyre's row still names the depot it left, and showing that would
    be a false location. The register query answers no depot for the
    three disposal states, so the false name never leaves the server.
    Found by the builder check.
    A tyre taken back from the breakdown supplier is the same kind of
    case. Dispatch sets the depot to the supplier (`000067:1261`), and
    Return to stock with no depot named keeps it (`000067:1157-1159`),
    so an `IN_STOCK` row still names the supplier. A supplier is not a
    depot or store (U286 answer 3). For an `IN_STOCK` tyre, a depot on
    record that is not a `DEPOT` or `STORE` counts as no depot on record,
    in the register query and in `app.transfer_tyre`. The row shows the
    absence text, the picker offers every depot and store, and the
    event's `from_depot_id` is null, so the transfer places the tyre as
    U286 answer 6 says. Return to stock itself is not changed. Found by
    the code review (CR-1).

## What is left to the builder

- The exact text of the migration, in the house comment style
  (`db/migrations/000001_init.up.sql`), and whether the view is replaced
  in place or dropped and recreated.
- The round-trip catalogue for 000075 and the range text it updates
  (`scripts/provision-tenant.test.sh:8`, `:233`, `:469`;
  `db/CLAUDE.md:436`).
- A sweep of every reader of `tyre_event` that branches on `type` or
  `to_state`, to confirm a `TRANSFERRED` row changes none of them. The
  ones found so far: `app.last_movement` (wanted), `app.tyre_departures`
  (`000068_*.up.sql:135-152`, removal and rotation only),
  `v_exception_record`'s resolving event (`000068:663`) and
  `app.tyre_in_estate_asof`.
- Where the Location column sits among the register's columns, and the
  Transfer control's layout, within the Tread kit.
- Test names, section letters and helper reuse.
- The stale comment at `tyres_test.go:1643` and the "cannot name which
  retreader" comment at `TyreList.tsx:150` are on this branch's path once
  the row carries a depot. Fix what the change makes false.

## Definition of done

TYRE-100:

- A `ManageAssets` holder moves an `IN_STOCK` tyre from one active depot
  or store to another. The move is an append-only `tyre_event`, and
  `current_depot_id` is updated in the same transaction.
- The register shows the tyre's new location straight after the transfer.
- A DB test proves a tenant cannot transfer another tenant's tyre and
  cannot transfer a fitted one.

TYRE-372, with TYRE-365:

- `GET /api/depots` answers by capability, with the three Go tests.
- The dashboard picker test with a depot-scoped depot manager.
- The transfer picker reads the tenant-wide list.
- `fitments_test.go`'s capability row and `units.go`'s U42 comment are
  updated.
- The SRS rows are already pasted, so nothing is owed there.
- TYRE-365's two Go tests, each seen failing first.

Both: `make check` green.
