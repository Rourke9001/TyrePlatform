CREATE OR REPLACE FUNCTION app.current_session_id()
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
  SELECT nullif(current_setting('app.session_id', true), '')
$function$;

GRANT EXECUTE ON FUNCTION app.current_session_id TO app_rw;
