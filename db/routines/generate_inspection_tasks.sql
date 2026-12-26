CREATE OR REPLACE FUNCTION app.generate_inspection_tasks(p_as_of date)
 RETURNS integer
 LANGUAGE sql
AS $function$
  WITH due AS (
    SELECT s.tenant_id, s.id AS schedule_id, v.id AS vehicle_id,
           s.interval_days
      FROM app.inspection_schedule s
      JOIN app.vehicle v
        ON (s.vehicle_id = v.id
            OR (s.operating_group_id IS NOT NULL
                AND v.operating_group_id = s.operating_group_id))
     WHERE s.active
       AND v.status = 'ACTIVE'
       AND NOT EXISTS (
           SELECT 1 FROM app.inspection_task t
            WHERE t.schedule_id = s.id AND t.vehicle_id = v.id
              AND (t.state = 'OPEN'
                   OR t.due_at > (p_as_of::timestamp AT TIME ZONE 'UTC') - make_interval(days => s.interval_days)))),
  ins AS (
    INSERT INTO app.inspection_task (tenant_id, schedule_id, vehicle_id, due_at, state)
    SELECT d.tenant_id, d.schedule_id, d.vehicle_id,
           (p_as_of::timestamp AT TIME ZONE 'UTC') + make_interval(days => d.interval_days),
           'OPEN'::app.task_state
      FROM due d
    RETURNING 1)
  SELECT count(*)::int FROM ins
$function$;
