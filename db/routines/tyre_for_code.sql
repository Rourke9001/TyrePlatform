CREATE OR REPLACE FUNCTION app.tyre_for_code(p_code text, p_on date)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT latest.tyre_id FROM (
    SELECT DISTINCT ON (e.tyre_id) e.tyre_id, e.payload->>'display_code' AS code
      FROM app.tyre_event e
     -- A cast to date would use the session's time zone, which nothing sets.
     WHERE e.type = 'BRANDED'
       AND e.occurred_at < ((p_on + 1)::timestamp AT TIME ZONE 'UTC')
     ORDER BY e.tyre_id, e.occurred_at DESC
  ) latest
  WHERE latest.code = p_code
    AND app.tyre_in_estate_asof(latest.tyre_id, p_on);
$function$;
