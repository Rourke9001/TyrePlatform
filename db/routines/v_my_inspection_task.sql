CREATE OR REPLACE VIEW app.v_my_inspection_task WITH (security_invoker = true) AS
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
    t.outstanding AND r.user_id IS NULL AS escalated,
    COALESCE(( SELECT c.motive_vehicle_id
           FROM app.combination_member cm
             JOIN app.combination c ON c.tenant_id = cm.tenant_id AND c.id = cm.combination_id
          WHERE cm.tenant_id = t.tenant_id AND cm.vehicle_id = t.vehicle_id AND c.motive_vehicle_id <> t.vehicle_id AND tstzrange(c.effective_from, c.effective_to, '[)'::text) @> now() AND (c.motive_vehicle_id IN ( SELECT cv.vehicle_id
                   FROM app.v_capture_vehicle cv))), t.vehicle_id) AS capture_vehicle_id
   FROM ( SELECT it.id,
            it.tenant_id,
            it.schedule_id,
            it.vehicle_id,
            it.due_at,
            it.requested_by,
            it.state,
            it.completed_inspection_id,
            it.cancelled_reason,
            it.created_at,
            it.created_by,
            it.updated_at,
            it.updated_by,
            it.closed_at,
            it.overdue,
            it.outstanding
           FROM app.v_inspection_task it
          WHERE it.outstanding AND (it.vehicle_id IN ( SELECT cv.vehicle_id
                   FROM app.v_capture_vehicle cv))
         OFFSET 0) t
     -- OFFSET 0 stops Postgres folding this subquery in, which would run its function
     -- once for each use.
     JOIN LATERAL ( SELECT task_responsibility_at.user_id,
            task_responsibility_at.via
           FROM app.task_responsibility_at(t.id, now()) task_responsibility_at(user_id, via)
         OFFSET 0) r ON true
  WHERE r.user_id = app.current_actor_id();
