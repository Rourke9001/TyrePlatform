CREATE OR REPLACE FUNCTION app.predicted_threshold_range(p_tyre_id uuid, p_current_mm numeric, p_threshold_mm numeric)
 RETURNS TABLE(earliest date, latest date, reading_count integer, basis text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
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
  -- This runs for each row of the view. A badly shaped setting gives no band, because
  -- one raise would fail every forecast the tenant reads.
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
END $function$;
