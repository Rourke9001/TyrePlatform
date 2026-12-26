CREATE OR REPLACE FUNCTION app.tenant_day_instant(p_on date)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE tz text; today date;
BEGIN
  SELECT t.timezone INTO tz FROM app.tenant t WHERE t.id = app.current_tenant_id();
  today := app.tenant_today(tz);
  IF p_on IS NULL OR p_on = today THEN
    RETURN now();
  END IF;
  IF p_on > today THEN
    RETURN NULL;
  END IF;
  RETURN p_on::timestamp AT TIME ZONE tz;
END $function$;
