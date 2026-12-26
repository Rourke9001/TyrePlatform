CREATE OR REPLACE FUNCTION app.user_could_capture(p_user uuid, p_vehicle uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT p_from IS NOT NULL AND p_to IS NOT NULL AND EXISTS (
    SELECT 1 FROM app.v_capture_span s
     WHERE s.tenant_id = app.current_tenant_id()
       AND s.user_id = p_user AND s.vehicle_id = p_vehicle
       AND s.span && tstzrange(p_from, p_to, '[]'))
$function$;
