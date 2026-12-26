CREATE OR REPLACE VIEW app.v_inspection_task WITH (security_invoker = true) AS
SELECT id,
    tenant_id,
    schedule_id,
    vehicle_id,
    due_at,
    requested_by,
    state,
    completed_inspection_id,
    cancelled_reason,
    created_at,
    created_by,
    updated_at,
    updated_by,
    closed_at,
    state = 'OPEN'::app.task_state AND due_at < now() AS overdue,
    state = 'OPEN'::app.task_state AS outstanding
   FROM app.inspection_task it;
