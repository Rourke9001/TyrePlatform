CREATE OR REPLACE FUNCTION app.end_combination(p_combination uuid, p_ended_on date DEFAULT NULL::date)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  PERFORM app.end_combination_at(p_combination, app.tenant_day_instant(p_ended_on));
END $function$;
