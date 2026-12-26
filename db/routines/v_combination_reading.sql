CREATE OR REPLACE VIEW app.v_combination_reading WITH (security_invoker = true) AS
SELECT d.tenant_id,
    d.inspection_id,
    cm.sequence AS member_sequence,
    row_number() OVER (PARTITION BY d.inspection_id ORDER BY cm.sequence, d.sequence) AS combination_position,
    d.vehicle_id,
    d.fleet_number,
    d.unit_label,
    d.position_code AS unit_own_code,
    d.axle_number,
    d.axle_class,
    d.side,
    d.slot,
    d.is_spare,
    d.governing_tread_mm,
    d.width_spread_mm,
    d.measurements,
    d.pressure_kpa
   FROM app.v_reading_detail d
     JOIN app.inspection i ON i.id = d.inspection_id
     JOIN app.combination cb ON cb.id = i.combination_id
     JOIN app.combination_member cm ON cm.combination_id = cb.id AND cm.vehicle_id = d.vehicle_id
  WHERE NOT d.is_spare;
