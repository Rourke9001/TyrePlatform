CREATE OR REPLACE FUNCTION app.config_whole_number(p_value jsonb)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT CASE WHEN (p_value #>> '{}') ~ '^\s*[+-]?[0-9]{1,9}\s*$' THEN (p_value #>> '{}')::int END;
$function$;

REVOKE ALL ON FUNCTION app.config_whole_number FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.config_whole_number TO app_rw;
