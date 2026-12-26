CREATE OR REPLACE FUNCTION app.gauge_step_ok(p_mm numeric)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$ SELECT p_mm IN (1.0, 0.5, 0.1) $function$;
