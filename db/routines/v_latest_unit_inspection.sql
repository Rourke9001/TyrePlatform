CREATE OR REPLACE VIEW app.v_latest_unit_inspection WITH (security_invoker = true) AS
SELECT DISTINCT ON (r.tenant_id, r.vehicle_id) r.tenant_id,
    r.vehicle_id,
    i.id AS inspection_id,
    i.submitted_at,
    i.received_at
   FROM app.reading r
     JOIN app.inspection i ON i.id = r.inspection_id
  WHERE i.state <> 'VOIDED'::app.inspection_state
  ORDER BY r.tenant_id, r.vehicle_id, i.submitted_at DESC, i.received_at DESC, i.id;
