-- 000078 down. Restores the state the up migration found (docs/lessons.md,
-- 2026-10-01).

-- A two-point difference is dominated by rounding error at whole-millimetre
-- precision: a tyre wearing 0.8mm in a month reads as no wear at all, then as
-- 1mm the following month. Regression across ALL of a tyre's readings is far
-- more robust, because the rounding errors are independent and partly cancel
-- as readings accumulate (Q18). Needs no odometer, so it covers trailers.
CREATE OR REPLACE FUNCTION app.wear_rate_mm_per_month(p_tyre_id uuid)
RETURNS TABLE (rate_mm_per_month numeric, reading_count int, span_days int,
               last_read_at timestamptz)
LANGUAGE sql STABLE AS $$
  WITH pts AS (
    SELECT extract(epoch FROM i.submitted_at) / 86400.0 AS day,
           i.submitted_at,
           r.governing_tread_mm AS mm
      FROM app.reading r
      JOIN app.inspection i ON i.id = r.inspection_id
     WHERE r.tyre_id = p_tyre_id
       AND r.governing_tread_mm IS NOT NULL
       AND i.state <> 'VOIDED'
  )
  SELECT CASE WHEN count(*) >= 2 AND var_samp(day) > 0
              -- negative slope is wear; report it as a positive rate
              THEN round((-regr_slope(mm, day))::numeric * 30.44, 4)
              ELSE NULL END,
         count(*)::int,
         (max(day) - min(day))::int,
         max(submitted_at)
    FROM pts
$$;

-- CHG-062 / ADR-0010. Cost-per-km coverage is DISCLOSED, never a silent
-- average over whatever vehicles happen to have odometer readings.
CREATE OR REPLACE VIEW app.v_distance_coverage WITH (security_invoker = true) AS
SELECT v.tenant_id,
       count(*)                                                        AS vehicles_total,
       count(*) FILTER (WHERE o.readings > 1)                          AS vehicles_with_distance,
       count(*) FILTER (WHERE o.readings IS NULL OR o.readings <= 1)   AS vehicles_without_distance,
       round(100.0 * count(*) FILTER (WHERE o.readings > 1) / NULLIF(count(*), 0), 1)
                                                                       AS coverage_pct
  FROM app.vehicle v
  LEFT JOIN LATERAL (
        SELECT count(*) AS readings FROM app.vehicle_odometer_reading r
         WHERE r.vehicle_id = v.id) o ON true
 WHERE v.status = 'ACTIVE'
 GROUP BY v.tenant_id;

-- Only the -infinity rows that still hold the default go, as 000070's down
-- removes its keys: a tenant that held the key before 000078 kept its own
-- row, and the backfill wrote only the default.
DELETE FROM app.configuration
 WHERE key = 'forecast_band_slack'
   AND effective_from = '-infinity'
   AND value = '[{"min_readings": 6, "slack_pct": 15}, {"min_readings": 4, "slack_pct": 30}, {"min_readings": 2, "slack_pct": 50}]'::jsonb;
