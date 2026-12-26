CREATE OR REPLACE VIEW app.v_reading_photo WITH (security_invoker = true) AS
SELECT p.tenant_id,
    p.id AS photo_id,
    p.reading_id,
    r.inspection_id,
    i.submitted_at AS inspection_submitted_at,
    r.vehicle_id,
    r.position_id,
    pos.code AS position_code,
    p.captured_at,
    p.size_bytes,
    p.created_at
   FROM app.photo p
     JOIN app.reading r ON r.tenant_id = p.tenant_id AND r.id = p.reading_id
     JOIN app.inspection i ON i.tenant_id = r.tenant_id AND i.id = r.inspection_id
     JOIN app."position" pos ON pos.tenant_id = r.tenant_id AND pos.id = r.position_id;
