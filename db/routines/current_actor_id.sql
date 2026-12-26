CREATE OR REPLACE FUNCTION app.current_actor_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE
AS $function$
  SELECT nullif(current_setting('app.actor_id', true), '')::uuid
$function$;

GRANT EXECUTE ON FUNCTION app.current_actor_id TO app_rw;
