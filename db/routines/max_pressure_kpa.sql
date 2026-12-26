CREATE OR REPLACE FUNCTION app.max_pressure_kpa()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$ SELECT 1200 $function$;
