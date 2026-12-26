CREATE OR REPLACE FUNCTION app.capture_window_between(p_started timestamp with time zone, p_until timestamp with time zone)
 RETURNS tstzrange
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT tstzrange(least(greatest(p_started, p_until - make_interval(hours => h.hours)), p_until),
                   p_until, '[]')
    FROM (SELECT (app.required_setting(app.current_tenant_id(), 'inspection_max_duration_hours', now())
                  #>> '{}')::int AS hours) h
$function$;
