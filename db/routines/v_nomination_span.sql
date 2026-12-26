CREATE OR REPLACE VIEW app.v_nomination_span WITH (security_invoker = true) AS
SELECT n.tenant_id,
    n.id AS nomination_id,
    n.task_id,
    k.vehicle_id,
    n.user_id,
    n.nominated_at,
    tstzrange(n.nominated_at,
        CASE
            WHEN LEAST(nx.next_at, lp.lapse_at, k.closed_at) IS NULL THEN NULL::timestamp with time zone
            ELSE GREATEST(n.nominated_at, LEAST(nx.next_at, lp.lapse_at, k.closed_at))
        END, '[)'::text) * tstzrange(k.created_at, NULL::timestamp with time zone, '[)'::text) AS span
   FROM app.inspection_task_nomination n
     JOIN app.inspection_task k ON k.tenant_id = n.tenant_id AND k.id = n.task_id
     LEFT JOIN LATERAL ( SELECT min(n2.nominated_at) AS next_at
           FROM app.inspection_task_nomination n2
          WHERE n2.tenant_id = n.tenant_id AND n2.task_id = n.task_id AND n2.nominated_at > n.nominated_at) nx ON true
     LEFT JOIN LATERAL ( SELECT min(GREATEST(lower(c.span), n.nominated_at)) AS lapse_at
           FROM app.v_unit_coverage c
          WHERE c.tenant_id = k.tenant_id AND c.vehicle_id = k.vehicle_id AND (upper_inf(c.span) OR upper(c.span) > n.nominated_at)) lp ON true;
