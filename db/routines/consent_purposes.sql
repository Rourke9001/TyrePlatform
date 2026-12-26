CREATE OR REPLACE FUNCTION app.consent_purposes()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$ SELECT ARRAY['SERVICE_DELIVERY', 'ANONYMISED_BENCHMARKING'] $function$;
