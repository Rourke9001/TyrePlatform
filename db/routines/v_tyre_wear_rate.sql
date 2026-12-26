CREATE OR REPLACE VIEW app.v_tyre_wear_rate WITH (security_invoker = true) AS
SELECT ft.tenant_id,
    ft.tyre_id,
    ft.display_code,
    ft.vehicle_id,
    ft.fleet_number,
    ft.depot_name,
    ft.position_code,
    ft.is_spare,
    lr.submitted_at AS later_read_at,
    lr.odometer AS later_odometer,
    lr.governing_tread_mm AS later_tread_mm,
    er.submitted_at AS earlier_read_at,
    er.odometer AS earlier_odometer,
    er.governing_tread_mm AS earlier_tread_mm,
    lr.odometer - er.odometer AS distance_km,
    (lr.submitted_at AT TIME ZONE 'UTC'::text)::date - (er.submitted_at AT TIME ZONE 'UTC'::text)::date AS days_between,
    cfg.min_km AS min_distance_km,
        CASE
            WHEN er.odometer IS NOT NULL AND NOT fit.moved THEN app.wear_rate_mm_per_1000km(er.governing_tread_mm, lr.governing_tread_mm, er.odometer, lr.odometer)
            ELSE NULL::numeric
        END AS wear_rate_mm_per_1000km,
        CASE
            WHEN cfg.min_km IS NULL THEN 'NO_MIN_DISTANCE_POLICY'::text
            WHEN prev.odometer IS NULL THEN 'INSUFFICIENT_READINGS'::text
            WHEN er.odometer IS NULL THEN 'BELOW_MIN_DISTANCE'::text
            WHEN fit.moved THEN 'FITMENT_BETWEEN'::text
            ELSE 'MEASURED'::text
        END AS wear_rate_status
   FROM app.v_fitted_tread ft
     LEFT JOIN LATERAL ( SELECT ro.governing_tread_mm,
            ro.submitted_at,
            ro.odometer
           FROM app.v_tyre_reading_odometer ro
          WHERE ro.tyre_id = ft.tyre_id
          ORDER BY ro.submitted_at DESC
         LIMIT 1) lr ON true
     LEFT JOIN LATERAL ( SELECT (c.value #>> '{}'::text[])::bigint AS min_km
           FROM app.configuration c
          WHERE c.tenant_id = ft.tenant_id AND c.key = 'wear_rate_min_distance_km'::text AND c.effective_from < (((now() AT TIME ZONE 'UTC'::text)::date + 1)::timestamp without time zone AT TIME ZONE 'UTC'::text)
          ORDER BY c.effective_from DESC
         LIMIT 1) cfg ON true
     LEFT JOIN LATERAL ( SELECT ro.odometer
           FROM app.v_tyre_reading_odometer ro
          WHERE ro.tyre_id = ft.tyre_id AND ro.submitted_at < lr.submitted_at
          ORDER BY ro.submitted_at DESC
         LIMIT 1) prev ON true
     LEFT JOIN LATERAL ( SELECT ro.governing_tread_mm,
            ro.submitted_at,
            ro.odometer
           FROM app.v_tyre_reading_odometer ro
          WHERE ro.tyre_id = ft.tyre_id AND ro.submitted_at < lr.submitted_at AND ro.odometer <= (lr.odometer - cfg.min_km)
          ORDER BY ro.submitted_at DESC
         LIMIT 1) er ON true
     CROSS JOIN LATERAL ( SELECT (EXISTS ( SELECT 1
                   FROM app.fitment f
                  WHERE f.tyre_id = ft.tyre_id AND (f.fitted_at > er.submitted_at AND f.fitted_at <= lr.submitted_at OR f.removed_at > er.submitted_at AND f.removed_at <= lr.submitted_at))) AS moved) fit;
