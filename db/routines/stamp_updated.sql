CREATE OR REPLACE FUNCTION app.stamp_updated()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  NEW.updated_at := now();
  NEW.updated_by := app.current_actor_id();
  RETURN NEW;
END $function$;
