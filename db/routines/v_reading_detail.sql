CREATE OR REPLACE VIEW app.v_reading_detail WITH (security_invoker = true) AS
SELECT r.id AS reading_id,
    r.tenant_id,
    i.id AS inspection_id,
    i.submitted_at,
    i.odometer,
    r.vehicle_id,
    v.fleet_number,
    v.registration,
    p.code AS position_code,
    p.sequence,
    p.axle_number,
    p.axle_class,
    p.side,
    p.slot,
    p.is_spare,
    p.unit_label,
    r.tyre_id,
    r.governing_tread_mm,
    ( SELECT max(m.tread_mm) - min(m.tread_mm)
           FROM app.reading_measurement m
          WHERE m.reading_id = r.id) AS width_spread_mm,
    ( SELECT array_agg(m.tread_mm ORDER BY m.ordinal) AS array_agg
           FROM app.reading_measurement m
          WHERE m.reading_id = r.id) AS measurements,
    r.pressure_kpa,
    r.damage_flag,
    r.note,
    ( SELECT bool_and(m.orientation_known) AS bool_and
           FROM app.reading_measurement m
          WHERE m.reading_id = r.id) AS orientation_known
   FROM app.reading r
     JOIN app.inspection i ON i.id = r.inspection_id
     JOIN app.vehicle v ON v.id = r.vehicle_id
     JOIN app."position" p ON p.id = r.position_id
  WHERE i.state <> 'VOIDED'::app.inspection_state;
