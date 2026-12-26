CREATE OR REPLACE VIEW app.v_unit_inspection_warning WITH (security_invoker = true) AS
SELECT w.tenant_id,
    w.inspection_id,
    COALESCE(r.vehicle_id, i.vehicle_id) AS vehicle_id,
    w.id AS warning_id,
    w.warning_code,
    w.source,
        CASE
            WHEN w.warning_code <> 'FR-INS-063'::text THEN w.entered_value
            ELSE NULL::text
        END AS entered_value,
    w.response,
    w.raised_at,
    w.reading_id,
    p.code AS position_code
   FROM app.inspection_warning w
     JOIN app.inspection i ON i.id = w.inspection_id
     LEFT JOIN app.reading r ON r.id = w.reading_id
     LEFT JOIN app."position" p ON p.id = r.position_id;
