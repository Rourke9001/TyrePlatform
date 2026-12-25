# ADR-0010: Provenance, measured versus derived values

- **Status:** Accepted
- **Date:** 2026-08-22

## Decision

The system never shows a measured value and a derived or estimated one in the
same figure without saying which is which. Four rules carry it.

1. **Provenance belongs to the value, not to the tenant or the report.** It is
   stored on the row that holds the value, because the same column holds
   different kinds for different tyres: `tyre.cost_source`,
   `fitment.distance_source`, `reading_measurement.orientation_known`.
2. **Absence is stored as absence.** `NULL` or an explicit unknown, never a
   zero, a default or a guess. A zero is a claim: store a casing at 0 only
   when a retreader rejected it.
3. **A figure over part of the fleet says so.** It names how many it counted
   and how many it left out. A screen that averages the km wear rate must show
   `app.v_distance_coverage` beside it.
4. **A derived quantity carries its uncertainty.** A removal forecast is a
   range of dates with the number of readings behind it, never one date.

Where a measurement is missing, report a weaker measure, never a made-up one.
Without an odometer, wear is given in mm per month.

## Why

The product tells a fleet what its tyres are worth, and nobody has an earlier
figure to compare with. The first number a manager can check decides whether
the rest are believed. A gap makes people ask. A wrong number that looks
right makes them buy.

## What this rules out

- Filling a gap so that a report looks complete: a casing nobody has valued
  shown at 0, or a removal with no odometer given a distance. That distance
  is stored as `UNAVAILABLE`.
- Showing only what is fully measured. It lost because few tyres have an
  invoice price at the start, so most money figures would be missing.
- One clean number where the parts have different sources. Screens are busier
  for it, and some reports look emptier than a competitor's.
