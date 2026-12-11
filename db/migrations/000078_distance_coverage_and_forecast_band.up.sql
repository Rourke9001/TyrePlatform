-- ============================================================================
--  Distance coverage counts the units with a measured km wear rate (TYRE-168),
--  the mm per month slope is computed in numeric (TYRE-189 F4), and the
--  removal forecast's band is tenant configuration (TYRE-190 F10)
--  Implements: CHG-062, ADR-0010 rule 3 (TYRE-168); U291. BR-ANL-001
--  (TYRE-189 F4). CHG-113, rule 5 (TYRE-190 F10). Design:
--  docs/superpowers/specs/2026-12-11-distance-coverage-and-forecast-band-design.md
-- ============================================================================
-- Every routine here is written as db/CLAUDE.md, Adding a function, says.
-- Suite sections 21a to 21z and privileged case P46 pin it.

-- Each tenant that holds configuration gets a first forecast_band_slack row
-- at -infinity, the band seed_policy.py ships (TYRE-190 F10). As 000076
-- writes damage_types, a tenant that holds the key is skipped, since 000069
-- admits a -infinity row only as a key's first.
INSERT INTO app.configuration (tenant_id, key, value, effective_from)
SELECT t.tenant_id, 'forecast_band_slack',
       '[{"min_readings": 6, "slack_pct": 15}, {"min_readings": 4, "slack_pct": 30}, {"min_readings": 2, "slack_pct": 50}]'::jsonb,
       '-infinity'::timestamptz
  FROM (SELECT DISTINCT c.tenant_id FROM app.configuration c) t
 WHERE NOT EXISTS (SELECT 1 FROM app.configuration h
                    WHERE h.tenant_id = t.tenant_id AND h.key = 'forecast_band_slack');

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

-- ----------------------------------------------------------------------------
-- The slope (spec D3). TYRE-189 F4, BR-ANL-001: the slope is ordinary least
-- squares from exact numeric sums, x in days from the tyre's first reading,
-- because regr_slope is defined only for double precision (PostgreSQL 16,
-- Aggregate Functions for Statistics) and a float sum can depend on the order
-- rows arrive in. 000013 says why the rate is a regression over every reading.
CREATE OR REPLACE FUNCTION app.wear_rate_mm_per_month(p_tyre_id uuid)
RETURNS TABLE (rate_mm_per_month numeric, reading_count int, span_days int,
               last_read_at timestamptz)
LANGUAGE sql STABLE AS $$
  WITH pts AS (
    SELECT extract(epoch FROM i.submitted_at - min(i.submitted_at) OVER ()) / 86400 AS day,
           i.submitted_at,
           r.governing_tread_mm AS mm
      FROM app.reading r
      JOIN app.inspection i ON i.id = r.inspection_id
     WHERE r.tyre_id = p_tyre_id
       AND r.governing_tread_mm IS NOT NULL
       AND i.state <> 'VOIDED'
  ), s AS (
    SELECT count(*) AS n, sum(day) AS sx, sum(mm) AS sy, sum(day * mm) AS sxy,
           sum(day * day) AS sxx, var_samp(day) AS var_day,
           max(day) - min(day) AS span, max(submitted_at) AS last_at
      FROM pts
  )
  SELECT CASE WHEN n >= 2 AND var_day > 0
              -- negative slope is wear; report it as a positive rate
              THEN round(-((n * sxy - sx * sy) / (n * sxx - sx * sx)) * 30.44, 4)
              ELSE NULL END,
         n::int,
         span::int,
         last_at
    FROM s
$$;
