-- ============================================================================
--  Distance coverage counts the units with a measured km wear rate (TYRE-168)
--  Implements: CHG-062, ADR-0010 rule 3 (TYRE-168); U291. Design:
--  docs/superpowers/specs/2026-12-11-distance-coverage-and-forecast-band-design.md
-- ============================================================================
-- Every routine here is written as db/CLAUDE.md, Adding a function, says.
-- Suite sections 21a to 21z and privileged case P46 pin it.

-- ----------------------------------------------------------------------------
-- Coverage (spec D1). CHG-062, ADR-0010 rule 3: the km wear rate's
-- denominator is disclosed. A unit is covered when at least one tyre on it
-- carries a measured km rate (TYRE-143 decision 9 as refined by U291, 11 Dec
-- 2026), read from app.v_tyre_wear_rate, the one definition of a measured
-- km rate. The odometer timeline is not what is counted, since a trailer has
-- none of its own and its tyres are rated from the rig's inspection odometer
-- (TYRE-168).
CREATE OR REPLACE VIEW app.v_distance_coverage WITH (security_invoker = true) AS
SELECT v.tenant_id,
       count(*)                                                        AS vehicles_total,
       count(*) FILTER (WHERE m.vehicle_id IS NOT NULL)                AS vehicles_with_distance,
       count(*) FILTER (WHERE m.vehicle_id IS NULL)                    AS vehicles_without_distance,
       round(100.0 * count(*) FILTER (WHERE m.vehicle_id IS NOT NULL) / NULLIF(count(*), 0), 1)
                                                                       AS coverage_pct
  FROM app.vehicle v
  LEFT JOIN (SELECT DISTINCT w.vehicle_id FROM app.v_tyre_wear_rate w
              WHERE w.wear_rate_status = 'MEASURED') m ON m.vehicle_id = v.id
 WHERE v.status = 'ACTIVE'
 GROUP BY v.tenant_id;
