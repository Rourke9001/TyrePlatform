CREATE OR REPLACE FUNCTION app.max_tread_mm()
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$ SELECT 35::numeric $function$;
