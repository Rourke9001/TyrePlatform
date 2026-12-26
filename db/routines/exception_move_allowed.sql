CREATE OR REPLACE FUNCTION app.exception_move_allowed(p_from app.exception_state, p_to app.exception_state)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT COALESCE(CASE p_to
           WHEN 'ACKNOWLEDGED' THEN p_from = 'RAISED'
           WHEN 'ACTIONED' THEN p_from IN ('RAISED', 'ACKNOWLEDGED')
           WHEN 'CLOSED' THEN p_from IN ('RAISED', 'ACKNOWLEDGED', 'ACTIONED')
           ELSE false END, false)
$function$;

REVOKE ALL ON FUNCTION app.exception_move_allowed FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.exception_move_allowed TO app_rw;
