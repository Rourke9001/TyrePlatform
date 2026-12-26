CREATE OR REPLACE FUNCTION app.unit_has_odometer(p_kind app.unit_kind)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT p_kind IS NOT NULL AND p_kind <> 'TRAILER';
$function$;

REVOKE ALL ON FUNCTION app.unit_has_odometer FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.unit_has_odometer TO app_rw;
