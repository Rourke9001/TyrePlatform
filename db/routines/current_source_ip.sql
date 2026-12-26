CREATE OR REPLACE FUNCTION app.current_source_ip()
 RETURNS inet
 LANGUAGE sql
 STABLE
AS $function$
  SELECT CASE WHEN pg_input_is_valid(current_setting('app.source_ip', true), 'inet')
              THEN current_setting('app.source_ip', true)::inet END
$function$;

GRANT EXECUTE ON FUNCTION app.current_source_ip TO app_rw;
