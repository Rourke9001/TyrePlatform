CREATE OR REPLACE FUNCTION app.create_combination(p_motive uuid, p_towed jsonb, p_effective_on date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  RETURN app.create_combination_at(p_motive, p_towed, app.tenant_day_instant(p_effective_on));
END $function$;
