# ADR-0006: Where role and depot scoping is enforced

- **Status:** Accepted
- **Date:** 2026-08-21

## Decision

Row-level security keeps tenants apart, and nothing else. What a person may see inside
their own tenant is enforced in the API.

Each scope is written once in SQL, as a `security_invoker` view keyed on
`app.current_actor_id()`. A handler selects through the view and never writes the join
again:

- **A controller and an organisation admin** see the whole tenant.
- **Everyone else, in the fleet's records,** sees the units whose home depot is one of theirs
  (`app.v_depot_vehicle`, on `app.v_actor_depot`).
- **Everyone else, when capturing,** has the units of their open trip, which are the truck and
  the trailers in its rig, and any unit they are nominated for, with its rig
  (`app.v_capture_vehicle`).

A view matches no rows when no person is bound.

## Why

- A leak between tenants would end the business, so it is stopped in the database. A
  miss inside one tenant is a bug.
- The scopes are joins through trips, nominations and depots. As policies, those joins
  would read tables that have policies of their own, need owner-rights functions to break
  the loop, and cost time on every row of every query.
- Every tenant table carries the same policy, so one sweep in the suite can prove them all. A
  policy for each role and table could only be listed, not swept.
- Filters written by hand in each handler lost because one missed `WHERE` shows too much
  and nobody notices.

## What this rules out

- A policy that reads a role or a depot.
- A second copy of a scope's join, in Go or in SQL.
- A new route without a test that calls it as someone outside its scope. The database does not
  refuse a handler that reads the base table, so that test is the control.
- Using these views for a second kind of customer, such as a seller in a marketplace.
  What a seller sees crosses tenants by design, and only row-level security can hold that.
