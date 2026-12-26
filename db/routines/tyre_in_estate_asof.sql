CREATE OR REPLACE FUNCTION app.tyre_in_estate_asof(p_tyre uuid, p_as_at date)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT COALESCE(
           (SELECT e.to_state NOT IN ('SCRAPPED', 'LOST', 'SOLD')
              FROM app.tyre_event e
             WHERE e.tyre_id = p_tyre
               AND e.to_state IS NOT NULL
               AND e.occurred_at < ((p_as_at + 1)::timestamp AT TIME ZONE 'UTC')
             ORDER BY e.occurred_at DESC, e.recorded_at DESC
             LIMIT 1),
           (SELECT t.state NOT IN ('SCRAPPED', 'LOST', 'SOLD')
              FROM app.tyre t
             WHERE t.id = p_tyre
               AND NOT EXISTS (SELECT 1 FROM app.tyre_event e2
                                WHERE e2.tyre_id = p_tyre
                                  AND e2.to_state IS NOT NULL)),
           true)
$function$;
