CREATE OR REPLACE VIEW app.v_exception_record WITH (security_invoker = true) AS
SELECT e.tenant_id,
    e.id,
    e.rule_id,
    er.code AS rule_code,
    er.name AS rule_name,
    e.severity,
    e.severity = 'CRITICAL'::app.severity AS urgent,
    e.state,
    e.state <> ALL (ARRAY['CLOSED'::app.exception_state, 'SUPPRESSED'::app.exception_state]) AS open,
    e.subject_type,
    e.subject_id,
    e.vehicle_id,
    v.fleet_number,
    p.unit_label,
    v.home_depot_id AS depot_id,
    e.axle_class,
    e.position_code,
    e.position_code_2,
    e.is_spare,
    e.tyre_id,
    t.display_code,
    e.raised_inspection_id,
    ri.submitted_at AS raised_inspection_at,
    e.inspection_id,
    e.observed_at,
    e.measure_mm,
    e.measure_pct,
    e.threshold_mm,
    e.threshold_pct,
    e.detail,
    e.raised_at,
    e.assignee_id,
    au.display_name AS assignee_name,
    e.acknowledged_at,
    e.actioned_at,
    e.action_note,
    e.closed_at,
    e.closed_by,
    cu.display_name AS closed_by_name,
    e.closed_because,
    e.resolution_note,
    e.resolving_event_id,
    te.type AS resolving_event_type,
    te.occurred_at AS resolving_event_at,
    e.resolving_inspection_id,
    rsi.submitted_at AS resolving_inspection_at
   FROM app.exception e
     JOIN app.exception_rule er ON er.tenant_id = e.tenant_id AND er.id = e.rule_id
     JOIN app.vehicle v ON v.tenant_id = e.tenant_id AND v.id = e.vehicle_id
     LEFT JOIN app."position" p ON p.tenant_id = e.tenant_id AND p.configuration_id = v.configuration_id AND p.code = e.position_code
     LEFT JOIN app.tyre t ON t.tenant_id = e.tenant_id AND t.id = e.tyre_id
     LEFT JOIN app.app_user au ON au.tenant_id = e.tenant_id AND au.id = e.assignee_id
     LEFT JOIN app.app_user cu ON cu.tenant_id = e.tenant_id AND cu.id = e.closed_by
     LEFT JOIN app.tyre_event te ON te.tenant_id = e.tenant_id AND te.id = e.resolving_event_id
     JOIN app.inspection ri ON ri.tenant_id = e.tenant_id AND ri.id = e.raised_inspection_id
     LEFT JOIN app.inspection rsi ON rsi.tenant_id = e.tenant_id AND rsi.id = e.resolving_inspection_id;
