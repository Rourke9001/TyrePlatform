CREATE OR REPLACE FUNCTION app.capture_odometer(p_vehicle uuid, p_day date, p_keep_later boolean)
 RETURNS TABLE(last_km bigint, last_day date, last_age_days integer, base_km bigint, base_age_days integer, max_km bigint, projected_km bigint, rate_km_per_day numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT l.km, l.d, p_day - l.d, b.base_km, p_day - b.base_day, b.max_km,
         CASE WHEN p.km > l.km AND p.km <= 9223372036854775807
               AND NOT COALESCE(b.next_high_km - p.km > b.next_ceiling_km::numeric * GREATEST(1, b.next_day - p_day), false)
              THEN p.km::bigint END,
         b.rate_km_per_day
    FROM app.odometer_bounds(app.current_tenant_id(), p_vehicle, p_day) b
   CROSS JOIN LATERAL (
     SELECT CASE WHEN p_keep_later THEN b.latest_km ELSE b.floor_km END AS km,
            CASE WHEN p_keep_later THEN b.latest_day ELSE b.floor_day END AS d) l
   CROSS JOIN LATERAL (
     SELECT CASE WHEN p_day - l.d > 0 AND b.rate_km_per_day IS NOT NULL
                 THEN least(round(l.km + b.rate_km_per_day * (p_day - l.d)), b.max_km, b.next_low_km) END AS km) p;
$function$;

REVOKE ALL ON FUNCTION app.capture_odometer FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.capture_odometer TO app_rw;
