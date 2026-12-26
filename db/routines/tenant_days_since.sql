CREATE OR REPLACE FUNCTION app.tenant_days_since(p_at timestamp with time zone)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT app.tenant_today(t.timezone) - app.tenant_today(t.timezone, p_at)
    FROM app.tenant t
   WHERE t.id = app.current_tenant_id()
$function$;
