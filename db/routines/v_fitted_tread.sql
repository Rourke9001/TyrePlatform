CREATE OR REPLACE VIEW app.v_fitted_tread WITH (security_invoker = true) AS
SELECT t.tenant_id,
    t.id AS tyre_id,
    t.display_code,
    t.status,
    v.id AS vehicle_id,
    v.fleet_number,
    d.id AS depot_id,
    d.name AS depot_name,
    pos.code AS position_code,
    pos.is_spare,
    lr.governing_tread_mm AS current_tread_mm,
    lr.submitted_at AS read_at
   FROM app.tyre t
     JOIN app.fitment f ON f.tyre_id = t.id AND f.removed_at IS NULL
     JOIN app.vehicle v ON v.id = f.vehicle_id
     JOIN app."position" pos ON pos.id = f.position_id
     LEFT JOIN app.depot d ON d.id = v.home_depot_id
     LEFT JOIN LATERAL ( SELECT r.governing_tread_mm,
            i.submitted_at
           FROM app.reading r
             JOIN app.inspection i ON i.id = r.inspection_id
          WHERE r.tyre_id = t.id AND i.state <> 'VOIDED'::app.inspection_state AND r.governing_tread_mm IS NOT NULL
          ORDER BY i.submitted_at DESC, i.received_at DESC, i.id
         LIMIT 1) lr ON true;
