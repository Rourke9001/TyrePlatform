CREATE OR REPLACE VIEW app.v_inspection_task_driver WITH (security_invoker = true) AS
SELECT t.id,
    t.tenant_id,
    t.schedule_id,
    t.vehicle_id,
    t.due_at,
    t.requested_by,
    t.state,
    t.completed_inspection_id,
    t.cancelled_reason,
    t.created_at,
    t.created_by,
    t.updated_at,
    t.updated_by,
    t.closed_at,
    t.overdue,
    t.outstanding,
    r.user_id AS responsible_user_id,
    r.via AS responsible_via,
    t.outstanding AND r.user_id IS NULL AS escalated
   FROM app.v_inspection_task t
     -- OFFSET 0 stops Postgres folding this subquery in, which would run its function
     -- once for each use.
     LEFT JOIN LATERAL ( SELECT task_responsibility_at.user_id,
            task_responsibility_at.via
           FROM app.task_responsibility_at(t.id, now()) task_responsibility_at(user_id, via)
         OFFSET 0) r ON true;
