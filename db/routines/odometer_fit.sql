CREATE OR REPLACE FUNCTION app.odometer_fit(p_tenant uuid, p_vehicle uuid, p_day date, p_km bigint, p_file jsonb DEFAULT '[]'::jsonb)
 RETURNS TABLE(clash text, other_day date, other_km bigint, other_source text, other_line integer, ceiling_km integer, prev_day date, prev_km bigint, prev_source text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  RETURN QUERY
  SELECT x.cl,
         CASE x.cl WHEN 'BELOW' THEN b.floor_day WHEN 'CLIMB' THEN b.base_day
                   WHEN 'ABOVE' THEN b.next_day WHEN 'NEXT_CLIMB' THEN b.next_day END,
         CASE x.cl WHEN 'BELOW' THEN b.floor_km WHEN 'CLIMB' THEN b.base_km
                   WHEN 'ABOVE' THEN b.next_low_km WHEN 'NEXT_CLIMB' THEN b.next_high_km END,
         CASE x.cl WHEN 'BELOW' THEN b.floor_source WHEN 'CLIMB' THEN b.base_source
                   WHEN 'ABOVE' THEN b.next_low_source WHEN 'NEXT_CLIMB' THEN b.next_high_source END,
         CASE x.cl WHEN 'BELOW' THEN b.floor_line WHEN 'CLIMB' THEN b.base_line
                   WHEN 'ABOVE' THEN b.next_low_line WHEN 'NEXT_CLIMB' THEN b.next_high_line END,
         CASE x.cl WHEN 'NEXT_CLIMB' THEN b.next_ceiling_km ELSE b.ceiling_km END,
         b.floor_day, b.floor_km, b.floor_source
    FROM app.odometer_bounds(p_tenant, p_vehicle, p_day, p_file) b
   CROSS JOIN LATERAL (
     SELECT CASE WHEN p_km < b.floor_km THEN 'BELOW'
                 WHEN p_km > b.next_low_km THEN 'ABOVE'
                 WHEN p_km > b.max_km THEN 'CLIMB'
                 WHEN b.next_high_km - p_km::numeric > b.next_ceiling_km::numeric * GREATEST(1, b.next_day - p_day)
                 THEN 'NEXT_CLIMB'
            END AS cl) x;
END $function$;

REVOKE ALL ON FUNCTION app.odometer_fit FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.odometer_fit TO app_rw;
