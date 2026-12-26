CREATE OR REPLACE FUNCTION app.tenant_today(p_tz text, p_at timestamp with time zone DEFAULT now())
 RETURNS date
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT (p_at AT TIME ZONE p_tz)::date
$function$;
