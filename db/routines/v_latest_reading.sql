CREATE OR REPLACE VIEW app.v_latest_reading WITH (security_invoker = true) AS
SELECT d.reading_id,
    d.tenant_id,
    d.inspection_id,
    d.submitted_at,
    d.odometer,
    d.vehicle_id,
    d.fleet_number,
    d.registration,
    d.position_code,
    d.sequence,
    d.axle_number,
    d.axle_class,
    d.side,
    d.slot,
    d.is_spare,
    d.unit_label,
    d.tyre_id,
    d.governing_tread_mm,
    d.width_spread_mm,
    d.measurements,
    d.pressure_kpa,
    d.damage_flag,
    d.note,
    d.orientation_known,
    r.pressure_temperature,
    t.size_id,
    v.home_depot_id AS depot_id,
    r.damage_type
   FROM app.v_reading_detail d
     JOIN app.v_latest_unit_inspection l ON l.tenant_id = d.tenant_id AND l.vehicle_id = d.vehicle_id AND l.inspection_id = d.inspection_id
     JOIN app.reading r ON r.id = d.reading_id
     JOIN app.vehicle v ON v.id = d.vehicle_id
     LEFT JOIN app.tyre t ON t.id = d.tyre_id;
