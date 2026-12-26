CREATE OR REPLACE FUNCTION app.unit_inspection_status(p_as_at date)
 RETURNS TABLE(tenant_id uuid, vehicle_id uuid, fleet_number text, depot_id uuid, last_inspected_at timestamp with time zone, days_since integer, interval_days integer, scheduled boolean, covered boolean, stale boolean)
 LANGUAGE sql
 STABLE
AS $function$
  SELECT v.tenant_id,
         v.id,
         v.fleet_number,
         v.home_depot_id,
         li.submitted_at,
         CASE WHEN li.submitted_at IS NOT NULL
              THEN (p_as_at - app.tenant_today(tn.timezone, li.submitted_at)) END,
         sch.interval_days,
         sch.interval_days IS NOT NULL,
         CASE WHEN sch.interval_days IS NULL THEN NULL
              ELSE li.submitted_at IS NOT NULL
                   AND (p_as_at - app.tenant_today(tn.timezone, li.submitted_at)) <= sch.interval_days END,
         CASE WHEN st.days IS NULL THEN NULL
              ELSE li.submitted_at IS NULL
                   OR (p_as_at - app.tenant_today(tn.timezone, li.submitted_at)) > st.days END
    FROM app.vehicle v
    JOIN app.tenant tn ON tn.id = v.tenant_id
    CROSS JOIN LATERAL (SELECT ((p_as_at + 1)::timestamp AT TIME ZONE tn.timezone) AS ts) bound
    LEFT JOIN LATERAL (
         SELECT i.submitted_at
           FROM app.reading r
           JOIN app.inspection i ON i.id = r.inspection_id
          WHERE r.vehicle_id = v.id
            AND i.state <> 'VOIDED'
            AND i.submitted_at < bound.ts
          ORDER BY i.submitted_at DESC
          LIMIT 1) li ON true
    LEFT JOIN LATERAL (
         SELECT s.interval_days
           FROM app.inspection_schedule s
          WHERE s.tenant_id = v.tenant_id
            AND s.active
            AND (s.vehicle_id = v.id
                 OR (s.vehicle_id IS NULL AND s.operating_group_id = v.operating_group_id))
          ORDER BY (s.vehicle_id IS NOT NULL) DESC, s.created_at DESC
          LIMIT 1) sch ON true
    -- OFFSET 0 stops Postgres folding this subquery in, which would run config_for
    -- twice for each unit.
    LEFT JOIN LATERAL (
         SELECT (app.config_for(v.tenant_id, 'reading_staleness_days', bound.ts) #>> '{}')::int AS days
          OFFSET 0) st ON true
   WHERE v.status = 'ACTIVE'
$function$;
