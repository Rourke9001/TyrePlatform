CREATE OR REPLACE VIEW app.v_exception_timeline WITH (security_invoker = true) AS
SELECT a.tenant_id,
    a.entity_id AS exception_id,
    a.id AS entry_id,
    a.at,
    a.actor_id,
    actor.display_name AS actor_name,
    (a.before ->> 'state'::text)::app.exception_state AS state_before,
    (a.after ->> 'state'::text)::app.exception_state AS state_after,
    (a.before ->> 'assignee_id'::text)::uuid AS assignee_before,
    bu.display_name AS assignee_before_name,
    (a.after ->> 'assignee_id'::text)::uuid AS assignee_after,
    au.display_name AS assignee_after_name,
        CASE
            WHEN (a.after ->> 'state'::text) IS DISTINCT FROM (a.before ->> 'state'::text) THEN
            CASE a.after ->> 'state'::text
                WHEN 'ACTIONED'::text THEN a.after ->> 'action_note'::text
                WHEN 'CLOSED'::text THEN a.after ->> 'resolution_note'::text
                ELSE NULL::text
            END
            ELSE NULL::text
        END AS note,
        CASE
            WHEN (a.after ->> 'state'::text) = 'CLOSED'::text AND (a.before ->> 'state'::text) IS DISTINCT FROM 'CLOSED'::text THEN (a.after ->> 'closed_because'::text)::app.exception_closure
            ELSE NULL::app.exception_closure
        END AS closed_because,
    (a.after ->> 'inspection_id'::text)::uuid AS inspection_id,
    i.submitted_at AS inspection_at
   FROM app.audit_log a
     LEFT JOIN app.app_user actor ON actor.tenant_id = a.tenant_id AND actor.id = a.actor_id
     LEFT JOIN app.app_user bu ON bu.tenant_id = a.tenant_id AND bu.id = ((a.before ->> 'assignee_id'::text)::uuid)
     LEFT JOIN app.app_user au ON au.tenant_id = a.tenant_id AND au.id = ((a.after ->> 'assignee_id'::text)::uuid)
     LEFT JOIN app.inspection i ON i.tenant_id = a.tenant_id AND i.id = ((a.after ->> 'inspection_id'::text)::uuid)
  WHERE a.entity_type = 'exception'::text AND (a.action = 'INSERT'::text OR (a.before ->> 'state'::text) IS DISTINCT FROM (a.after ->> 'state'::text) OR (a.before ->> 'assignee_id'::text) IS DISTINCT FROM (a.after ->> 'assignee_id'::text));
