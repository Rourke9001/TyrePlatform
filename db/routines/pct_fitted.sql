CREATE OR REPLACE FUNCTION app.pct_fitted(p_fitted bigint, p_expected bigint)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT CASE WHEN p_expected = 0 THEN NULL ELSE (100 * p_fitted / p_expected)::int END
$function$;

REVOKE ALL ON FUNCTION app.pct_fitted FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.pct_fitted TO app_rw;
