CREATE OR REPLACE FUNCTION app.tenant_day_end(p_timezone text, p_on date)
 RETURNS timestamp with time zone
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT ((p_on + 1)::timestamp AT TIME ZONE p_timezone) - interval '1 microsecond'
$function$;
