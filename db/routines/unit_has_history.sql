CREATE OR REPLACE FUNCTION app.unit_has_history(p_vehicle uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM app.fitment    f WHERE f.vehicle_id = p_vehicle)
      OR EXISTS (SELECT 1 FROM app.inspection i WHERE i.vehicle_id = p_vehicle)
      OR EXISTS (SELECT 1 FROM app.reading    r WHERE r.vehicle_id = p_vehicle)
$function$;
