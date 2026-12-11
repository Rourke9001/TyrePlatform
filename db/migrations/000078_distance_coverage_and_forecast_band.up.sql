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
-- at -infinity, the band seed_policy.py ships (TYRE-190 F10). A tenant that
-- holds the key is skipped, since 000069 admits a -infinity row only as a
-- key's first.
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

-- ----------------------------------------------------------------------------
-- The forecast band (spec D2). CHG-113, rule 5, TYRE-190 F10: the widths and
-- the reading counts they start at are the tenant's forecast_band_slack, and
-- a tyre takes the first entry its reading count reaches. The key is read at
-- the end of today UTC, because config_for is strict (000007:19) and a row
-- is never dated before its transaction (000069), so a row written today is
-- in force today. No entry reached, the key absent included, means
-- NO_BAND_POLICY and no range. 000013 says why the forecast is a range.
CREATE OR REPLACE FUNCTION app.predicted_threshold_range(
  p_tyre_id uuid, p_current_mm numeric, p_threshold_mm numeric)
RETURNS TABLE (earliest date, latest date, reading_count int, basis text)
LANGUAGE plpgsql STABLE
SET search_path = app, pg_temp AS $$
DECLARE w record; band jsonb; anchor date; remaining numeric; months numeric; slack numeric; pct numeric;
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

  SELECT app.config_for(t.tenant_id, 'forecast_band_slack',
           ((now() AT TIME ZONE 'UTC')::date + 1)::timestamp AT TIME ZONE 'UTC')
    INTO band
    FROM app.tyre t WHERE t.id = p_tyre_id;
  -- A value of any other shape than provisioning admits is no band, never a
  -- raise, since this runs per row of the view and one raise fails every
  -- forecast read the tenant makes (TYRE-168). The CASE keeps each cast
  -- behind its type test, and one bad entry voids the whole list.
  IF jsonb_typeof(band) = 'array' AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(band) b(e)
        WHERE CASE WHEN jsonb_typeof(b.e -> 'min_readings') = 'number'
                    AND jsonb_typeof(b.e -> 'slack_pct') = 'number'
                   THEN (b.e -> 'min_readings')::numeric <> trunc((b.e -> 'min_readings')::numeric)
                     OR (b.e -> 'slack_pct')::numeric <= 0
                     OR (b.e -> 'slack_pct')::numeric > 100
                   ELSE true END) THEN
    SELECT (b.e -> 'slack_pct')::numeric INTO pct
      FROM jsonb_array_elements(band) WITH ORDINALITY AS b(e, ord)
     WHERE (b.e -> 'min_readings')::numeric <= w.reading_count
     ORDER BY b.ord
     LIMIT 1;
  END IF;
  IF pct IS NULL THEN
    RETURN QUERY SELECT NULL::date, NULL::date, w.reading_count, 'NO_BAND_POLICY';
    RETURN;
  END IF;

  anchor    := (w.last_read_at AT TIME ZONE 'UTC')::date;
  remaining := GREATEST(0, p_current_mm - p_threshold_mm);
  months    := remaining / w.rate_mm_per_month;
  slack     := months * (pct / 100);

  RETURN QUERY SELECT
    (anchor + ((months - slack) * 30.44)::int)::date,
    (anchor + ((months + slack) * 30.44)::int)::date,
    w.reading_count,
    'REGRESSION_MM_PER_MONTH';
END $$;

-- A tyre no band reaches is not a forecast, so it leaves the FORECAST count
-- the removal-forecast endpoint and the FR-DSH-009 tile read, as a missing
-- threshold policy does (CHG-113, TYRE-190 F10). 000048 says why the
-- resolver sits behind an OFFSET 0 fence and why the ::numeric.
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
            WHEN pred.basis = 'NO_BAND_POLICY'     THEN 'NO_BAND_POLICY'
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
