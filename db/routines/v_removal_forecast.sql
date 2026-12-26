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
        CASE
            WHEN thr.mm IS NOT NULL AND ft.current_tread_mm IS NOT NULL AND ft.current_tread_mm <= thr.mm THEN (ft.read_at AT TIME ZONE 'UTC'::text)::date
            ELSE pred.earliest
        END AS earliest_removal_date,
        CASE
            WHEN thr.mm IS NOT NULL AND ft.current_tread_mm IS NOT NULL AND ft.current_tread_mm <= thr.mm THEN (ft.read_at AT TIME ZONE 'UTC'::text)::date
            ELSE pred.latest
        END AS latest_removal_date,
        CASE
            WHEN thr.mm IS NOT NULL AND ft.current_tread_mm IS NOT NULL AND ft.current_tread_mm <= thr.mm THEN 'AT_OR_BELOW_THRESHOLD'::text
            ELSE pred.basis
        END AS basis,
        CASE
            WHEN thr.mm IS NULL THEN 'NO_THRESHOLD_POLICY'::text
            WHEN ft.current_tread_mm IS NULL THEN 'INSUFFICIENT_DATA'::text
            WHEN ft.current_tread_mm <= thr.mm THEN 'AT_OR_BELOW_THRESHOLD'::text
            WHEN w.rate_mm_per_month IS NULL THEN 'INSUFFICIENT_DATA'::text
            WHEN w.rate_mm_per_month <= 0::numeric THEN 'NO_MEASURABLE_WEAR'::text
            WHEN pred.basis = 'NO_BAND_POLICY'::text THEN 'NO_BAND_POLICY'::text
            ELSE 'FORECAST'::text
        END AS forecast_status
   FROM app.v_fitted_tread ft
     -- OFFSET 0 stops Postgres folding this subquery in, which would run its function
     -- once for each use.
     CROSS JOIN LATERAL ( SELECT (app.threshold_policy_in_force(ft.tenant_id, NULL::uuid, NULL::app.axle_class)).retread_threshold_mm::numeric AS mm
         OFFSET 0) thr
     CROSS JOIN LATERAL app.wear_rate_mm_per_month(ft.tyre_id) w(rate_mm_per_month, reading_count, span_days, last_read_at)
     CROSS JOIN LATERAL app.predicted_threshold_range(ft.tyre_id, ft.current_tread_mm, thr.mm) pred(earliest, latest, reading_count, basis)
     LEFT JOIN LATERAL ( SELECT wr.wear_rate_mm_per_1000km
           FROM app.v_tyre_wear_rate wr
          WHERE wr.tyre_id = ft.tyre_id
         LIMIT 1) osib ON true;
