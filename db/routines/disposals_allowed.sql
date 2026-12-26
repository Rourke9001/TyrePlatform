CREATE OR REPLACE FUNCTION app.disposals_allowed(p_state app.tyre_state)
 RETURNS app.tyre_state[]
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE p_state WHEN 'REMOVED'  THEN '{SCRAPPED,SOLD,LOST}'
                      WHEN 'IN_STOCK' THEN '{SCRAPPED,LOST}'
                      ELSE '{}' END::app.tyre_state[]
$function$;
