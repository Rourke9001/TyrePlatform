# ADR-0007: The unit-centric fleet model

- **Status:** Accepted
- **Date:** 2026-08-22

## Decision

The unit is what we model. A rig is a dated list of units, not a layout of its own.

1. A unit is a horse, a trailer, a rigid or a light vehicle. It numbers its own wheel
   positions from 1, and coupling it to another unit never changes them.
2. A rig (`app.combination`) records which units ran together, and from when to when. A
   unit does not need one.
3. The running number across a rig, 1 to 26 on a superlink, is worked out from the units in
   their order each time it is shown. It is never stored.
4. A reading belongs to a unit and that unit's own position. The positions are rows of the
   layout, so two units with the same layout share them. A query about a position names the
   unit as well.
5. Body type is a fact about the unit, not a layout. A tipper and a flat deck with the same
   axles share one.
6. Positions count from the foremost axle back, and from left to right across each axle. A
   dual axle reads left outer, left inner, right inner, right outer.
7. A unit has a status. Recurring inspections are raised for `ACTIVE` units only.
8. Spares belong to the unit, as positions of its layout. Nothing may assume that a unit
   has exactly one.
9. Every position has an axle type: fixed, self-steering or lifting. A wear average keeps
   the types apart and leaves lifting axles out, because a raised axle does not wear.

The platform ships six layouts. Horse 4x2, horse 6x4 and the 2-axle trailer are
`CONFIRMED`. The 3-axle trailer, rigid 4x2 and light vehicle 4x2 are `UNVERIFIED`: they
come from what is common on South African roads, not from a fleet we have seen.
`docs/runbooks/provision-a-tenant.md`, step 1, is where they are checked with a client.

## Why

- Trailers move between horses from one trip to the next. A number that depends on the rig
  is wrong as soon as the rig changes.
- The position is stamped on every reading when it is captured. Had it been the rig's
  number, old readings could be put right only by knowing which rig was coupled that day,
  and that is not always recorded.
- A layout for each whole rig lost because every new trailer type multiplies against every
  horse, and one trailer would have two identities: alone and in a rig.
- Rigs are still recorded, because an inspection sees one anyway.

## What this rules out

- A stored rig number, or a table that maps rig numbers to unit positions.
- A layout that describes more than one unit.
- Tying a tyre to a unit. A fitment is a dated link between a tyre and a unit's position,
  so a rotation closes one and opens another, and a tyre in the store has none.
