CREATE OR REPLACE FUNCTION app.trip_start_blockers(p_motive uuid, p_add_trailers uuid[] DEFAULT '{}'::uuid[])
 RETURNS TABLE(task_id uuid, vehicle_id uuid, fleet_number text, due_at timestamp with time zone, due_on date, walk_order integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  WITH zone AS (
    SELECT t.timezone AS tz FROM app.tenant t WHERE t.id = app.current_tenant_id()),
  rig AS (
    SELECT cm.vehicle_id, cm.sequence
      FROM app.combination c
      JOIN app.combination_member cm ON cm.tenant_id = c.tenant_id AND cm.combination_id = c.id
     WHERE c.tenant_id = app.current_tenant_id() AND c.motive_vehicle_id = p_motive
       AND c.effective_to IS NULL AND cm.vehicle_id <> p_motive),
  units AS (
    SELECT DISTINCT ON (x.vehicle_id) x.vehicle_id, x.walk_order
      FROM (SELECT p_motive AS vehicle_id, 1 AS walk_order
            UNION ALL
            SELECT r.vehicle_id, r.sequence FROM rig r
            UNION ALL
            SELECT a.id, (SELECT COALESCE(max(r.sequence), 1) FROM rig r) + a.ord::int
              FROM unnest(COALESCE(p_add_trailers, '{}'::uuid[])) WITH ORDINALITY a(id, ord)
              JOIN app.vehicle av ON av.tenant_id = app.current_tenant_id() AND av.id = a.id
             WHERE av.unit_kind = 'TRAILER'
               AND NOT EXISTS (SELECT 1
                                 FROM app.combination_member cm
                                 JOIN app.combination c ON c.tenant_id = cm.tenant_id AND c.id = cm.combination_id
                                WHERE cm.tenant_id = app.current_tenant_id() AND cm.vehicle_id = a.id
                                  AND cm.vehicle_id <> c.motive_vehicle_id AND c.effective_to IS NULL)) x
     ORDER BY x.vehicle_id, x.walk_order)
  SELECT k.id, k.vehicle_id, v.fleet_number, k.due_at, (k.due_at AT TIME ZONE z.tz)::date, u.walk_order
    FROM units u
    CROSS JOIN zone z
    JOIN app.inspection_task k ON k.tenant_id = app.current_tenant_id()
     AND k.vehicle_id = u.vehicle_id AND k.state = 'OPEN'
    JOIN app.vehicle v ON v.tenant_id = k.tenant_id AND v.id = k.vehicle_id
   WHERE COALESCE((app.config_for(app.current_tenant_id(), 'due_inspection_blocks_trip', now()) #>> '{}')::boolean,
                  true)
     AND (k.due_at AT TIME ZONE z.tz)::date <= app.tenant_today(z.tz)
   ORDER BY u.walk_order, k.due_at, k.id
$function$;
