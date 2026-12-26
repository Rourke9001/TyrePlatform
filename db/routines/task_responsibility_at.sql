CREATE OR REPLACE FUNCTION app.task_responsibility_at(p_task uuid, p_at timestamp with time zone)
 RETURNS TABLE(user_id uuid, via text)
 LANGUAGE sql
 STABLE
AS $function$
  SELECT r.user_id, r.via
    FROM app.inspection_task k
   CROSS JOIN LATERAL (
     SELECT c.user_id, 'TRIP'::text AS via, 1 AS rank,
            NULL::timestamptz AS nominated_at, NULL::uuid AS nomination_id
       FROM app.v_unit_coverage c
      WHERE c.tenant_id = k.tenant_id AND c.vehicle_id = k.vehicle_id AND c.span @> p_at
     UNION ALL
     SELECT ns.user_id, 'NOMINATION', 2, ns.nominated_at, ns.nomination_id
       FROM app.v_nomination_span ns
      WHERE ns.tenant_id = k.tenant_id AND ns.task_id = k.id AND ns.span @> p_at
     UNION ALL
     SELECT ns.user_id, 'MOTIVE_NOMINATION', 3, ns.nominated_at, ns.nomination_id
       FROM app.combination_member cm
       JOIN app.combination c ON c.tenant_id = cm.tenant_id AND c.id = cm.combination_id
        AND cm.vehicle_id <> c.motive_vehicle_id
        AND tstzrange(c.effective_from, c.effective_to, '[)') @> p_at
       JOIN app.v_nomination_span ns ON ns.tenant_id = c.tenant_id
        AND ns.vehicle_id = c.motive_vehicle_id AND ns.span @> p_at
      WHERE cm.tenant_id = k.tenant_id AND cm.vehicle_id = k.vehicle_id
   ) r
   WHERE k.id = p_task
     AND k.created_at <= p_at AND (k.closed_at IS NULL OR k.closed_at > p_at)
   ORDER BY r.rank, r.nominated_at DESC NULLS LAST, r.nomination_id
   LIMIT 1
$function$;
