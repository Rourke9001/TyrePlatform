-- 000078 down. Restores the state the up migration found (docs/lessons.md,
-- 2026-10-01).

-- A forecast is judged against the policy in force now (FR-ANL-004,
-- TYRE-142). thr.mm is read at several sites below, so the resolver sits
-- behind an OFFSET 0 fence (TYRE-41).
-- The ::numeric keeps removal_threshold_mm the unconstrained numeric it is
-- declared as, which CREATE OR REPLACE VIEW requires of an existing column.
CREATE OR REPLACE VIEW app.v_removal_forecast WITH (security_invoker = true) AS
SELECT ft.tenant_id,
       ft.tyre_id,
       ft.display_code,
       ft.vehicle_id,
       ft.fleet_number,
       ft.depot_name,
       ft.position_code,
       ft.is_spare,
       ft.current_tread_mm,
       ft.read_at AS later_read_at,
       thr.mm AS removal_threshold_mm,
       w.rate_mm_per_month AS wear_rate_mm_per_month,
       osib.wear_rate_mm_per_1000km,
       w.reading_count,
       CASE WHEN thr.mm IS NOT NULL AND ft.current_tread_mm IS NOT NULL
             AND ft.current_tread_mm <= thr.mm
            THEN (ft.read_at AT TIME ZONE 'UTC')::date
            ELSE pred.earliest END AS earliest_removal_date,
       CASE WHEN thr.mm IS NOT NULL AND ft.current_tread_mm IS NOT NULL
             AND ft.current_tread_mm <= thr.mm
            THEN (ft.read_at AT TIME ZONE 'UTC')::date
            ELSE pred.latest END AS latest_removal_date,
       CASE WHEN thr.mm IS NOT NULL AND ft.current_tread_mm IS NOT NULL
             AND ft.current_tread_mm <= thr.mm
            THEN 'AT_OR_BELOW_THRESHOLD' ELSE pred.basis END AS basis,
       CASE WHEN thr.mm IS NULL                    THEN 'NO_THRESHOLD_POLICY'
            WHEN ft.current_tread_mm IS NULL       THEN 'INSUFFICIENT_DATA'
            WHEN ft.current_tread_mm <= thr.mm     THEN 'AT_OR_BELOW_THRESHOLD'
            WHEN w.rate_mm_per_month IS NULL       THEN 'INSUFFICIENT_DATA'
            WHEN w.rate_mm_per_month <= 0          THEN 'NO_MEASURABLE_WEAR'
            ELSE 'FORECAST' END AS forecast_status
  FROM app.v_fitted_tread ft
  CROSS JOIN LATERAL (
       SELECT (app.threshold_policy_in_force(ft.tenant_id, NULL, NULL)).retread_threshold_mm::numeric AS mm
       OFFSET 0) thr
  CROSS JOIN LATERAL app.wear_rate_mm_per_month(ft.tyre_id) w
  CROSS JOIN LATERAL app.predicted_threshold_range(
       ft.tyre_id, ft.current_tread_mm, thr.mm) pred
  LEFT JOIN LATERAL (
       SELECT wr.wear_rate_mm_per_1000km
         FROM app.v_tyre_wear_rate wr
        WHERE wr.tyre_id = ft.tyre_id
        LIMIT 1) osib ON true;

-- Predictions are RANGES, never point dates. With +/-0.5mm rounding on each
-- reading the rate carries real uncertainty, and "week 40" is a false
-- precision that will eventually be caught out and cost trust. The reading
-- count travels with the answer so the consumer can see how much to believe
-- (ADR-0010). The slack multiplier is an honesty band scaled by how little
-- underpins the estimate, a heuristic, not a statistical interval, which is
-- why the basis says REGRESSION_MM_PER_MONTH and not "95% CI".
--
-- Anchored to the tyre's own latest reading, not to when someone looks: a
-- projection that shifts because the suite ran on a different day is not
-- reproducible (the 000009 principle, kept).
CREATE OR REPLACE FUNCTION app.predicted_threshold_range(
  p_tyre_id uuid, p_current_mm numeric, p_threshold_mm numeric)
RETURNS TABLE (earliest date, latest date, reading_count int, basis text)
LANGUAGE plpgsql STABLE
SET search_path = app, pg_temp AS $$
DECLARE w record; anchor date; remaining numeric; months numeric; slack numeric;
BEGIN
  SELECT * INTO w FROM app.wear_rate_mm_per_month(p_tyre_id);

  IF w.rate_mm_per_month IS NULL THEN
    RETURN QUERY SELECT NULL::date, NULL::date, COALESCE(w.reading_count, 0), 'INSUFFICIENT_DATA';
    RETURN;
  END IF;
  IF w.rate_mm_per_month <= 0 THEN
    RETURN QUERY SELECT NULL::date, NULL::date, w.reading_count, 'NO_MEASURABLE_WEAR';
    RETURN;
  END IF;

  anchor    := (w.last_read_at AT TIME ZONE 'UTC')::date;
  remaining := GREATEST(0, p_current_mm - p_threshold_mm);
  months    := remaining / w.rate_mm_per_month;
  -- Widen the band when few readings underpin the estimate.
  slack     := months * CASE WHEN w.reading_count >= 6 THEN 0.15
                             WHEN w.reading_count >= 4 THEN 0.30
                             ELSE 0.50 END;

  RETURN QUERY SELECT
    (anchor + ((months - slack) * 30.44)::int)::date,
    (anchor + ((months + slack) * 30.44)::int)::date,
    w.reading_count,
    'REGRESSION_MM_PER_MONTH';
END $$;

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

-- Only a -infinity row that still holds the default, with no later row of
-- the key over it, goes: the backfill wrote only the default (TYRE-190 F10),
-- and a baseline under a tenant's later row could never return, since the up
-- skips a tenant that holds the key and a -infinity row is admitted only as
-- a key's first (TYRE-168).
DELETE FROM app.configuration c
 WHERE c.key = 'forecast_band_slack'
   AND c.effective_from = '-infinity'
   AND c.value = '[{"min_readings": 6, "slack_pct": 15}, {"min_readings": 4, "slack_pct": 30}, {"min_readings": 2, "slack_pct": 50}]'::jsonb
   AND NOT EXISTS (SELECT 1 FROM app.configuration o
                    WHERE o.tenant_id = c.tenant_id AND o.key = c.key
                      AND o.effective_from > c.effective_from);
